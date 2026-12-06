import { createHash, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { conflict, rejected } from '../../../../../platform/errors/index.ts';
import {
  MIN_DECIDING_PAIRS,
  compareExperiment,
  isRunFinished,
  isSplitGroup,
  observeRun,
  planProbes,
  probeId,
  probeInputOf,
  sourceSkip,
  type ProbeExperiment,
  type ProbeObservation,
  type ProbeRunSpec,
  type ProbeStartRequest,
  type ProbeView,
  type RunState,
} from '../../../types/index.ts';
import { probeAdmissionFingerprint } from '../fingerprint.ts';
import { harnessProbe } from '../harness-probe.ts';
import { keepProposal } from '../keep-proposal.ts';
import { groupOf, validateVariants } from '../plan-input.ts';
import { probeStats } from '../probe-stats.ts';
import type { RunProbesDependencies } from '../service.ts';

export function lastRepetition(experiment: ProbeExperiment): number {
  return experiment.runs.reduce((last, run) => Math.max(last, run.repetition), 0);
}

export function isActive(experiment: ProbeExperiment): boolean {
  return experiment.stopped === null && experiment.runs.length < experiment.planned;
}

export function specsOf(experiment: ProbeExperiment, repetition: number): ProbeRunSpec[] {
  return experiment.candidates.map((candidate) => ({ candidate, repetition }));
}

export function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Check immutable launch dependencies before an automatic pair spends another place. */
export function verifyProbeLaunchInput(experiment: ProbeExperiment, source: RunState): void {
  if (experiment.automatic !== true) return;
  const input = experiment.input;
  const config = experiment.configs?.[experiment.candidates[0]!];
  if (input === undefined || config === undefined)
    throw rejected('the automatic probe has no pinned launch input');
  const group = [...(source.split === null ? [] : [source.split]), ...source.groups].find(
    (entry) => entry.slug === experiment.sourceGroup,
  );
  if (
    source.run.id !== experiment.sourceRun ||
    source.run.repository !== experiment.repository ||
    source.run.pipeline !== experiment.pipeline ||
    source.run.baseCommit !== experiment.baseCommit ||
    group?.task !== experiment.task ||
    group.title !== input.groupTitle ||
    (source.split?.slug === group.slug) !== input.split ||
    source.run.provider !== input.provider ||
    source.run.number !== input.number ||
    experiment.groupTitle !== input.groupTitle ||
    experiment.split !== input.split ||
    experiment.provider !== input.provider ||
    JSON.stringify(experiment.skip) !== JSON.stringify(input.skip) ||
    JSON.stringify(sourceSkip(config, source)) !== JSON.stringify(input.skip) ||
    JSON.stringify(source.run.attachments) !== JSON.stringify(input.attachments)
  )
    throw rejected('the source input of the automatic probe changed');
  for (const skill of input.skills) {
    const digest = createHash('sha256').update(readFileSync(skill.path)).digest('hex');
    if (digest !== skill.digest) throw rejected('a pinned skill of the automatic probe changed');
  }
}

/** Validate a manual request and capture its immutable launch inputs before admission. */
export function manualPlan(
  params: ProbeStartRequest,
  dependencies: Pick<RunProbesDependencies, 'states' | 'config' | 'now'>,
) {
  const source = dependencies.states.lookup(params.runId);
  if (!source) throw rejected(`unknown run \`${params.runId}\``);
  const group = groupOf(source, params.group ?? null);
  const config = dependencies.config.load(source.run.repository);
  const plan = planProbes({
    sourceRun: source.run.id,
    sourceGroup: group.slug,
    repository: source.run.repository,
    pipeline: source.run.pipeline,
    task: group.task,
    baseCommit: source.run.baseCommit,
    candidates: params.candidates,
    repetitions: params.repetitions,
    budget: { maxRuns: params.maxRuns, maxTokens: params.maxTokens ?? null },
  });
  validateVariants(config, plan.pipeline, plan.candidates);
  const experiment: ProbeExperiment = {
    id: probeId(dependencies.now(), randomInt(36 ** 4)),
    repository: plan.repository,
    sourceRun: plan.sourceRun,
    sourceGroup: plan.sourceGroup,
    groupTitle: group.title,
    split: isSplitGroup(group),
    pipeline: plan.pipeline,
    task: plan.task,
    baseCommit: plan.baseCommit,
    provider: source.run.provider,
    skip: sourceSkip(config, source),
    candidates: plan.candidates,
    repetitions: plan.repetitions,
    budget: plan.budget,
    planned: plan.runs.length,
    stopped: null,
    stopReason: null,
    runs: [],
    createdAt: dependencies.now(),
    proposalPath: null,
  };
  return { source, plan, config, experiment };
}

export function manualFingerprint(prepared: ReturnType<typeof manualPlan>): string {
  const { plan, config, source, experiment } = prepared;
  return probeAdmissionFingerprint({
    plan,
    config,
    source: probeInputOf(source),
    skip: experiment.skip,
    groupTitle: experiment.groupTitle,
    split: experiment.split,
  });
}

type ViewDependencies = Pick<RunProbesDependencies, 'states' | 'check' | 'stats' | 'store'>;

/** Private admission evidence, invalidated by executor changes during asynchronous checks. */
export async function decisionSnapshot(dependencies: ViewDependencies, id: string) {
  const experiment = dependencies.store.load(id);
  if (!experiment) throw rejected(`unknown probe experiment \`${id}\``);
  const snapshot = structuredClone(experiment);
  const view = await probeView(dependencies, snapshot);
  const current = dependencies.store.load(id);
  // Saving a proposal path is only presentation; cancellation, waiting and membership are not.
  if (
    !current ||
    JSON.stringify({ ...current, proposalPath: null }) !==
      JSON.stringify({ ...snapshot, proposalPath: null })
  )
    throw conflict('improvements.comparison_stale', 'Experiment changed during verification');
  return { ...view, experiment: { ...snapshot, proposalPath: view.proposalPath } };
}

async function observe(
  dependencies: ViewDependencies,
  experiment: ProbeExperiment,
): Promise<ProbeObservation[]> {
  const observations: ProbeObservation[] = [];
  // Capture every member before the first asynchronous check. A view describes one read, not a
  // mixture of members before and after the executor advanced the experiment.
  const members = experiment.runs.map((run) => ({
    run,
    state: structuredClone(dependencies.states.lookup(run.runId) ?? null),
  }));
  for (const { run, state } of members) {
    let check = null;
    let error: string | null = null;
    if (state !== null && isRunFinished(state)) {
      try {
        check = await dependencies.check(state);
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
      }
    }
    const observation = observeRun(run, state, check, error);
    observations.push(
      state === null
        ? observation
        : {
            ...observation,
            summary: harnessProbe(state, check, error, await probeStats(dependencies.stats, state)),
          },
    );
  }
  return observations;
}

function warningsOf(experiment: ProbeExperiment): string[] {
  if (experiment.repetitions >= MIN_DECIDING_PAIRS) return [];
  return [
    `${experiment.repetitions} repetition(s) per candidate: a difference needs at least ${MIN_DECIDING_PAIRS} decided pairs to be significant`,
  ];
}

export async function probeView(
  dependencies: ViewDependencies,
  experiment: ProbeExperiment,
): Promise<ProbeView> {
  const snapshot = structuredClone(experiment);
  // A launcher can materialize a member and fail before acknowledging it. Include those
  // exact durable ids in the read snapshot too, without waiting for daemon restoration.
  for (const member of snapshot.pendingRuns ?? []) {
    if (
      dependencies.states.lookup(member.runId) !== undefined &&
      !snapshot.runs.some((run) => run.runId === member.runId)
    )
      snapshot.runs.push(member);
  }
  const comparison = compareExperiment(snapshot, await observe(dependencies, snapshot));
  const current = keepProposal(dependencies.store, snapshot, comparison);
  // keepProposal may reload a newer executor snapshot after checking asynchronously. Never put
  // that newer membership next to an older comparison (in particular at a batch boundary).
  const same =
    JSON.stringify({ ...current, proposalPath: null }) ===
    JSON.stringify({ ...snapshot, proposalPath: null });
  const {
    configs: _privateConfigs,
    input: _privateInput,
    planFingerprint: _privateFingerprint,
    ...publicExperiment
  } = snapshot;
  const proposalPath = same ? current.proposalPath : snapshot.proposalPath;
  return {
    experiment: { ...publicExperiment, proposalPath },
    status: comparison.status,
    comparison,
    proposalPath,
    warnings: warningsOf(snapshot),
  };
}
