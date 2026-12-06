import { createHash } from 'node:crypto';
import { rejected } from '../../../../platform/errors/index.ts';
import {
  findPipeline,
  groupPipeline,
  type ResolvedConfig,
} from '../../../swarm-config/types/index.ts';
import { verifyProbeLaunchInput } from './details/helpers.ts';
import type {
  ProbeExperiment,
  ProbeLauncher,
  ProbeRunSpec,
  ProbeStates,
  RunState,
} from '../../types/index.ts';
import { applySkip } from '../../types/skip.ts';

/**
 * Creates the missing runs of one repetition of the experiment. A member that already has a run
 * keeps it: one id per plan member, also after a retry or a restart between two launches. The
 * configuration of a variant is its pinned one when the plan carries it; otherwise the first
 * repetition reads `swarm.yaml` as the source did and every next one repeats the resolved
 * configuration of the first run of the same variant, so an edit of the file cannot change the
 * input of a running experiment. Every run belongs to the source run from creation.
 */
export async function createBatch(
  launcher: ProbeLauncher,
  states: ProbeStates,
  experiment: ProbeExperiment,
  specs: ProbeRunSpec[],
  source: RunState,
  save: () => void,
  verifyInput?: (experiment: ProbeExperiment, source: RunState) => Promise<void>,
): Promise<void> {
  if (!Array.isArray(experiment.pendingRuns)) {
    throw rejected(
      'legacy probe member identity is unavailable; an earlier launch cannot be ruled out, no missing members will be recreated',
    );
  }
  for (const spec of specs) {
    if (memberOf(experiment, spec) !== undefined) continue;
    if (experiment.automatic === true) {
      verifyProbeLaunchInput(experiment, source);
      if (verifyInput) await verifyInput(experiment, source);
      else if (experiment.input!.attachments.length > 0 || experiment.input!.skills.length > 0)
        throw rejected('the automatic probe dependencies cannot be verified');
      verifyProbeLaunchInput(experiment, source);
    }
    const reference =
      pinnedOf(experiment, spec.candidate) ?? referenceOf(states, experiment, spec.candidate);
    const pending: NonNullable<ProbeExperiment['pendingRuns']> = experiment.pendingRuns;
    let intent = pending.find(
      (entry) => entry.candidate === spec.candidate && entry.repetition === spec.repetition,
    );
    if (intent === undefined) {
      const key = JSON.stringify([experiment.id, spec.candidate, spec.repetition]);
      intent = {
        ...spec,
        runId: `p${createHash('sha256').update(key).digest('hex').slice(0, 30)}`,
      };
      pending.push(intent);
      save();
    }
    const created = await launcher.createProbe({
      automatic: experiment.automatic === true,
      runId: intent.runId,
      repository: experiment.repository,
      pipeline: experiment.pipeline,
      groupTitle: experiment.groupTitle,
      split: experiment.split,
      task: experiment.task,
      baseCommit: experiment.baseCommit,
      variant: spec.candidate,
      provider: experiment.provider,
      skip: [...experiment.skip],
      attachments: (experiment.input?.attachments ?? source.run.attachments).map((attachment) => ({
        ...attachment,
      })),
      number: experiment.input?.number ?? source.run.number,
      title: `probe ${spec.candidate} ${spec.repetition}`,
      probeOf: experiment.sourceRun,
      ...(reference === null ? {} : { config: resolvedInput(reference, experiment) }),
    });
    experiment.runs.push({ ...spec, runId: created.runId });
    experiment.pendingRuns = pending.filter((entry) => entry !== intent);
    save();
  }
}

/** Resolved snapshots bypass createRun's ordinary skip resolver; apply the pinned task skips. */
function resolvedInput(config: ResolvedConfig, experiment: ProbeExperiment): ResolvedConfig {
  if (experiment.automatic !== true) return config;
  const pipeline = findPipeline(config, experiment.pipeline);
  if (!pipeline) throw rejected('the pinned probe pipeline is missing');
  const present = new Set(groupPipeline(config, pipeline).steps.map((step) => step.id));
  return applySkip(
    config,
    experiment.pipeline,
    experiment.skip.filter((step) => present.has(step)),
  );
}

/** The run of one plan member, when it exists: the member never gets a second id. */
export function memberOf(
  experiment: ProbeExperiment,
  spec: ProbeRunSpec,
): { runId: string } | undefined {
  return experiment.runs.find(
    (run) => run.candidate === spec.candidate && run.repetition === spec.repetition,
  );
}

/** The plan members of one repetition that have no run yet. */
export function missingMembers(experiment: ProbeExperiment, repetition: number): ProbeRunSpec[] {
  return experiment.candidates
    .map((candidate) => ({ candidate, repetition }))
    .filter((spec) => memberOf(experiment, spec) === undefined);
}

/**
 * The resolved configuration of the first run of the variant: the one the repetitions repeat.
 * Null before the variant has a run. A lost sample stops the experiment: repeating another
 * configuration would compare something else.
 */
function referenceOf(
  states: ProbeStates,
  experiment: ProbeExperiment,
  candidate: string,
): ResolvedConfig | null {
  const run = experiment.runs.find((entry) => entry.candidate === candidate);
  if (run === undefined) return null;
  const state = states.lookup(run.runId);
  if (state === undefined) {
    throw rejected(
      `the run ${run.runId} of candidate ${candidate} is gone: its configuration cannot be repeated`,
    );
  }
  return state.run.config;
}

/** The pinned configuration of the plan, before any live read. */
function pinnedOf(experiment: ProbeExperiment, candidate: string): ResolvedConfig | null {
  return experiment.configs?.[candidate] ?? null;
}
