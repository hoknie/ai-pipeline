import { createHash } from 'node:crypto';
import type { RunsServices } from '../../../feature/runs/services/index.ts';
import {
  pairReport,
  applySkip,
  createRun,
  probeInputKeys,
  type ProbeExperiment,
  type ProbeObservation,
} from '../../../feature/runs/types/index.ts';
import type { DecisionBinding } from '../../../feature/improvements/types/index.ts';
import { candidateSnapshot } from '../../../feature/swarm-config/services/index.ts';
import type { ImprovementDecisionComparisonPort } from '../../../feature/improvements/ports/index.ts';
import { conflict } from '../../../platform/errors/index.ts';
import { probeExperimentOutcome } from './probe-experiments.ts';
import { probePlanFingerprint } from '../../../feature/improvements/services/index.ts';
import {
  findPipeline,
  groupPipeline,
  type ResolvedConfig,
} from '../../../feature/swarm-config/types/index.ts';

/** Reproduce createBatch's skips and createProbe's run-only delivery override. */
function expectedInput(binding: DecisionBinding, arm: DecisionBinding['plan']['baseline']) {
  const { plan } = binding;
  const input = plan.input!;
  const config = JSON.parse(arm.config) as ResolvedConfig;
  const pipeline = findPipeline(config, binding.pipeline);
  if (!pipeline)
    throw conflict('improvements.comparison_stale', 'Pinned probe pipeline is missing');
  const present = new Set(groupPipeline(config, pipeline).steps.map((step) => step.id));
  return probeInputKeys(
    createRun({
      id: 'expected',
      repository: binding.repository,
      pipeline: binding.pipeline,
      baseCommit: plan.baseCommit,
      config: applySkip(
        config,
        binding.pipeline,
        input.skip.filter((step) => present.has(step)),
      ),
      configIsResolved: true,
      dirtyWarning: false,
      groups: [{ title: input.groupTitle, task: plan.task }],
      split: input.split,
      number: input.number,
      now: 0,
      autoDeliver: false,
      variant: arm.variant,
      provider: input.provider,
      attachments: input.attachments,
    }),
  );
}

/** Match createBatch's identity using the admitted experiment, not stored membership. */
function expectedRunId(binding: DecisionBinding, candidate: string, repetition: number) {
  const key = JSON.stringify([binding.experiment.runExperimentId, candidate, repetition]);
  return `p${createHash('sha256').update(key).digest('hex').slice(0, 30)}`;
}

/** Mutual equality between children does not bind their identity or input to the admitted plan. */
function verifyObservations(
  binding: DecisionBinding,
  stored: ProbeExperiment,
  observations: ProbeObservation[],
) {
  const plan = binding.plan;
  const configs = new Map(
    [plan.baseline, plan.candidate].map((arm) => [arm.variant, expectedInput(binding, arm)]),
  );
  const members = new Map(stored.runs.map((member) => [member.runId, member]));
  const specs = new Set(stored.runs.map((member) => `${member.candidate}:${member.repetition}`));
  if (
    members.size !== stored.runs.length ||
    specs.size !== stored.runs.length ||
    stored.runs.some(
      (member) =>
        !configs.has(member.candidate) ||
        !Number.isInteger(member.repetition) ||
        member.repetition < 1 ||
        member.repetition > plan.repetitions ||
        member.runId !== expectedRunId(binding, member.candidate, member.repetition),
    ) ||
    observations.length !== members.size ||
    new Set(observations.map((entry) => entry.runId)).size !== members.size ||
    observations.some((entry) => {
      const member = members.get(entry.runId);
      return (
        !member ||
        entry.candidate !== member.candidate ||
        entry.repetition !== member.repetition ||
        entry.input?.context !== configs.get(member.candidate)?.context ||
        entry.input?.config !== configs.get(member.candidate)?.config
      );
    })
  )
    throw conflict(
      'improvements.comparison_stale',
      'Experiment observations do not match the proposal input',
    );
}

/** Consult the experiment owner; do not infer a recommendation from an agent's prose. */
export function decisionComparison(runs: RunsServices): ImprovementDecisionComparisonPort {
  return {
    async verify(binding) {
      const id = binding.experiment.runExperimentId;
      const view = await runs.probes.decisionSnapshot(id);
      const stored = view.experiment;
      const plan = binding.plan;
      if (
        plan.baseline.config !== binding.candidate.baseSnapshot ||
        plan.candidate.config !== binding.candidate.resultSnapshot ||
        !stored ||
        stored.repository !== binding.repository ||
        stored.pipeline !== binding.pipeline ||
        stored.sourceRun !== plan.rootRunId ||
        stored.sourceGroup !== plan.sourceGroup ||
        !plan.input ||
        candidateSnapshot(stored.input) !== candidateSnapshot(plan.input) ||
        stored.planFingerprint !==
          probePlanFingerprint([binding.repository, binding.pipeline, plan.rootRunId, plan]) ||
        stored.groupTitle !== plan.input.groupTitle ||
        stored.split !== plan.input.split ||
        stored.provider !== plan.input.provider ||
        candidateSnapshot(stored.skip) !== candidateSnapshot(plan.input.skip) ||
        stored.task !== plan.task ||
        stored.baseCommit !== plan.baseCommit ||
        stored.repetitions !== plan.repetitions ||
        stored.candidates.length !== 2 ||
        stored.candidates[0] !== plan.baseline.variant ||
        stored.candidates[1] !== plan.candidate.variant ||
        candidateSnapshot(stored.configs?.[plan.baseline.variant]) !== plan.baseline.config ||
        candidateSnapshot(stored.configs?.[plan.candidate.variant]) !== plan.candidate.config
      )
        throw conflict(
          'improvements.comparison_stale',
          'Experiment snapshots do not match the proposal',
        );
      const result = probeExperimentOutcome(id, view);
      verifyObservations(binding, stored, view.comparison.observations);
      const versus = view.comparison.versus.find(
        (entry) => entry.candidate === plan.candidate.variant,
      );
      const safe = pairReport(stored, view.comparison.observations, plan.candidate.variant).safe;
      return {
        comparisonRef: `probe-comparison:${id}`,
        finished:
          result?.finished === true &&
          stored.stopped === null &&
          (stored.waiting ?? null) === null &&
          stored.runs.length === plan.repetitions * 2 &&
          (stored.pendingRuns?.length ?? 0) === 0,
        outcome: result?.outcome ?? 'insufficient',
        winner: view.comparison.winner === plan.candidate.variant ? 'candidate' : null,
        decisivePairs: (versus?.wins ?? 0) + (versus?.losses ?? 0),
        pValue: versus?.pValue ?? 1,
        allPairsStrictlyBetter:
          safe && versus?.wins === plan.repetitions && versus.losses === 0 && versus.ties === 0,
        allChecksKnown:
          view.comparison.observations.length === plan.repetitions * 2 &&
          view.comparison.observations.every(
            (entry) =>
              entry.finished &&
              entry.summary?.check.applied !== null &&
              entry.summary?.check.applied !== undefined &&
              entry.summary.check.error === null &&
              entry.error === null,
          ),
      };
    },
  };
}
