import type {
  ImprovementProbeExperimentsPort,
  ProbeExperimentOutcome,
} from '../../../feature/improvements/ports/index.ts';
import { createHash } from 'node:crypto';
import type { RunsServices } from '../../../feature/runs/services/index.ts';
import { isRunFinished, pairReport } from '../../../feature/runs/types/index.ts';
import type { ResolvedConfig } from '../../../feature/swarm-config/types/index.ts';

type ProbeView = Awaited<ReturnType<RunsServices['probes']['show']>>;

/** Read executor state only, without running comparison, capture, or git checks. */
function observationKey(runs: RunsServices, id: string): string {
  const experiment = runs.probes.find(id);
  const members = [...(experiment?.runs ?? []), ...(experiment?.pendingRuns ?? [])];
  return createHash('sha256')
    .update(JSON.stringify([experiment, members.map(({ runId }) => runs.states.lookup(runId))]))
    .digest('hex');
}

/** The variant that carries the candidate's change: the second of the two, baseline first. */
function improvedOf(view: ProbeView): string | null {
  return view.experiment.candidates[1] ?? null;
}

/** A check that did not run, or a probe that changed files outside its worktree: not trustworthy. */
function unsafeSignal(view: ProbeView): boolean {
  return view.comparison.observations.some(
    (observation) =>
      (observation.finished && observation.error !== null) ||
      (observation.outsideChanges !== null && observation.outsideChanges > 0),
  );
}

/** Whether any finished probe of the experiment has unknown token measurements. */
function unknownTokens(view: ProbeView): boolean {
  return view.comparison.observations.some(
    (observation) =>
      observation.finished &&
      (observation.summary === undefined ||
        observation.summary.inputTokens == null ||
        observation.summary.outputTokens == null),
  );
}

/** Cancel only the experiment's runs; late completions remain in its history. */
async function stopExperiment(runs: RunsServices, id: string): Promise<string[]> {
  // Halt first: a batch already in the serial queue may create a member before halt wins. Its
  // member must be included too, while later batches must see the durable stop.
  if (runs.probes.find(id) === null) return [];
  await runs.probes.halt(id, 'the improvement was cancelled');
  const members = await runs.engine.serial(async () => {
    const current = runs.probes.find(id);
    return structuredClone([...(current?.runs ?? []), ...(current?.pendingRuns ?? [])]);
  });
  const stopped: string[] = [];
  for (const run of new Map(members.map((member) => [member.runId, member])).values()) {
    const state = runs.states.lookup(run.runId);
    if (state === undefined || isRunFinished(state)) continue;
    try {
      await runs.requests.event(run.runId, { kind: 'cancel', group: null });
      stopped.push(run.runId);
    } catch (error) {
      // Only a member that actually settled first is benign. A transient request failure must
      // leave cancellation retryable rather than abandoning a still-running exact member.
      const latest = runs.states.lookup(run.runId);
      if (latest !== undefined && !isRunFinished(latest)) throw error;
    }
  }
  return stopped;
}

/**
 * The existing comparison is the only judge: six pair wins that the harness comparison itself
 * calls safe may propose to a person; everything else concludes without a proposal. Nothing here
 * applies a change: the improvement only records the outcome and the reference to the comparison.
 */
export function improvementProbeExperiments(runs: RunsServices): ImprovementProbeExperimentsPort {
  return {
    observationKey: (id) => observationKey(runs, id),
    start: async (plan) => {
      const started = await runs.engine.serial(() =>
        runs.probes.startAdmitted({
          id: plan.id,
          plan: {
            sourceRun: plan.plan.rootRunId,
            sourceGroup: plan.plan.sourceGroup,
            task: plan.plan.task,
            baseCommit: plan.plan.baseCommit,
            ...(plan.plan.input === undefined ? {} : { input: plan.plan.input }),
            repetitions: plan.plan.repetitions,
            candidates: [
              {
                variant: plan.plan.baseline.variant,
                config: JSON.parse(plan.plan.baseline.config) as ResolvedConfig,
              },
              {
                variant: plan.plan.candidate.variant,
                config: JSON.parse(plan.plan.candidate.config) as ResolvedConfig,
              },
            ],
          },
          fingerprint: plan.fingerprint,
        }),
      );
      return started;
    },

    result: async (id) => {
      let view: ProbeView;
      try {
        view = await runs.probes.show(id);
      } catch (error) {
        if (runs.probes.find(id) === null) return null;
        throw error;
      }
      return probeExperimentOutcome(id, view);
    },

    stop: (id) => stopExperiment(runs, id),
  };
}

/** Derive every admission signal from the same experiment-owner view. */
export function probeExperimentOutcome(id: string, view: ProbeView): ProbeExperimentOutcome {
  const improved = improvedOf(view);
  const { comparison } = view;
  // A held plan (a stopped queue, a disabled area) has nothing new to decide yet: the next
  // batch may still come, so a wait is not a conclusion even with no unfinished probe.
  const finished =
    comparison.status !== 'running' &&
    (view.experiment.waiting ?? null) === null &&
    (view.experiment.stopped !== null || view.experiment.runs.length >= view.experiment.planned);
  const same = comparison.versus.find((entry) => entry.candidate === improved);
  const safe =
    improved !== null &&
    comparison.winner === improved &&
    pairReport(view.experiment, comparison.observations, comparison.winner).safe;
  const incomplete =
    comparison.status === 'failed' ||
    comparison.status === 'budget_exhausted' ||
    unsafeSignal(view) ||
    (same !== undefined && !same.sameInput);
  const outcome: ProbeExperimentOutcome['outcome'] =
    finished && safe && !incomplete ? 'positive' : incomplete ? 'unsafe' : 'insufficient';
  const result: ProbeExperimentOutcome = {
    runIds: view.experiment.runs.map(({ candidate, repetition, runId }) => ({
      candidate,
      repetition,
      runId,
    })),
    status: comparison.status,
    finished,
    comparisonRef: `probe-comparison:${id}`,
    outcome,
    reason: comparison.reason,
    winner: comparison.winner,
    spent: {
      runs: comparison.spent.runs,
      tokens: comparison.spent.tokens,
      unknownTokens: unknownTokens(view),
    },
  };
  return result;
}
