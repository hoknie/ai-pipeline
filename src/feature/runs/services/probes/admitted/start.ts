import { conflict, rejected } from '../../../../../platform/errors/index.ts';
import { verifyProbeLaunchInput } from '../details/helpers.ts';
import {
  type ProbeAdmittedStart,
  type ProbeExperiment,
  type ProbeStates,
  type RunState,
} from '../../../types/index.ts';

/**
 * Resolves only exact durable launch intents. Source/title similarity is never membership:
 * manual experiments can repeat the same source, candidate and repetition at the same time.
 */
export function adoptMembers(
  experiment: ProbeExperiment,
  probes: readonly { id: string; probeOf: string; title: string | null }[],
): void {
  for (const intent of experiment.pendingRuns ?? []) {
    const matches = probes.filter(
      (probe) => probe.id === intent.runId && probe.probeOf === experiment.sourceRun,
    );
    if (matches.length !== 1) continue;
    if (!experiment.runs.some((run) => run.runId === intent.runId))
      experiment.runs.push({ ...intent });
  }
  experiment.pendingRuns = experiment.pendingRuns?.filter(
    (intent) => !experiment.runs.some((run) => run.runId === intent.runId),
  );
}

/** Looks the source run up once for the plan: the launch input the experiment repeats. */
export function sourceOfPlan(states: ProbeStates, plan: ProbeAdmittedStart): RunState {
  const source = states.lookup(plan.plan.sourceRun);
  if (source === undefined) {
    throw rejected(`unknown source run \`${plan.plan.sourceRun}\` of the admitted plan`);
  }
  return source;
}

/** The experiment of an admitted plan, pinned input and one id with its plan. */
export function experimentOfAdmitted(
  plan: ProbeAdmittedStart,
  source: RunState,
  now: number,
): ProbeExperiment {
  const group =
    source.groups.find((entry) => entry.slug === plan.plan.sourceGroup) ??
    (source.split !== null && source.split.slug === plan.plan.sourceGroup
      ? source.split
      : undefined);
  if (group === undefined) {
    throw rejected(`run ${source.run.id} has no group \`${plan.plan.sourceGroup}\` to probe`);
  }
  const configs = Object.fromEntries(
    plan.plan.candidates.map((candidate) => [candidate.variant, candidate.config]),
  );
  const input = plan.plan.input;
  if (input === undefined) throw rejected('the admitted automatic plan has no pinned launch input');
  const experiment: ProbeExperiment = {
    id: plan.id,
    repository: source.run.repository,
    sourceRun: plan.plan.sourceRun,
    sourceGroup: plan.plan.sourceGroup,
    groupTitle: input.groupTitle,
    split: input.split,
    pipeline: source.run.pipeline,
    task: plan.plan.task,
    baseCommit: plan.plan.baseCommit,
    provider: input.provider,
    skip: [...input.skip],
    candidates: plan.plan.candidates.map((candidate) => candidate.variant),
    repetitions: plan.plan.repetitions,
    budget: {
      maxRuns: plan.plan.candidates.length * plan.plan.repetitions,
      maxTokens: null,
    },
    planned: plan.plan.candidates.length * plan.plan.repetitions,
    stopped: null,
    stopReason: null,
    runs: [],
    pendingRuns: [],
    createdAt: now,
    proposalPath: null,
    automatic: true,
    planFingerprint: plan.fingerprint,
    configs,
    input: structuredClone(input),
    waiting: null,
  };
  verifyProbeLaunchInput(experiment, source);
  return experiment;
}

/** One id, one plan: a stored experiment under an admitted id must repeat the same plan. */
export function verifyAdmittedIdentity(experiment: ProbeExperiment, fingerprint: string): void {
  if (experiment.automatic !== true || experiment.planFingerprint !== fingerprint) {
    throw conflict(
      'probe.admission_conflict',
      `probe experiment ${experiment.id} belongs to another plan`,
    );
  }
}
