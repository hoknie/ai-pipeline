import type { ImprovementAdmissionPort } from '../../feature/improvements/ports/index.ts';
import type { RunsServices } from '../../feature/runs/services/index.ts';
import {
  probeRootOf,
  ProbeBudgetError,
  type ProbeAdmissionOptions,
} from '../../feature/runs/types/index.ts';
import type { ConfigService } from '../../feature/swarm-config/services/index.ts';
import type { ImprovementAvailability } from '../../feature/swarm-config/types/index.ts';

interface Dependencies {
  config: ConfigService;
  runs: Pick<RunsServices, 'states'>;
  availability: (repository: string) => ImprovementAvailability | Promise<ImprovementAvailability>;
  now: () => number;
  reserve(
    request: { id: string; run: string; runs: number; now: number } & ProbeAdmissionOptions,
  ): void;
  release?(id: string): void | Promise<void>;
}

/** Authorize the actual root before entering the one shared admission journal. Never starts a run. */
export function improvementAdmission({
  config,
  runs,
  availability,
  now,
  reserve,
  release,
}: Dependencies): ImprovementAdmissionPort {
  return {
    release: async (id) => release?.(id),
    reserve: async (request) => {
      const rootId = probeRootOf((id) => runs.states.lookup(id)?.run, request.rootRunId);
      const root = runs.states.lookup(rootId)?.run;
      if (!root) return { admitted: false, reason: { code: 'unknown_root' } };
      if (root.repository !== request.repository || root.pipeline !== request.pipeline) {
        return { admitted: false, reason: { code: 'scope_mismatch' } };
      }
      const policy = config.resolveImprovementPolicy(
        request.repository,
        request.pipeline,
        await availability(request.repository),
      );
      if (policy.revision !== (request.authorizationRevision ?? request.policyRevision))
        return { admitted: false, reason: { code: 'policy_revision' } };
      if (!request.changeKind || !policy.changes.includes(request.changeKind))
        return { admitted: false, reason: { code: 'change_kind_disabled' } };
      if (policy.mode !== 'automatic_probes' || policy.unavailableReason) {
        return {
          admitted: false,
          reason: { code: policy.unavailableReason?.code ?? 'automatic_probes_disabled' },
        };
      }
      const global = config.improvementSettings({ level: 'global' }).effective.limits.probes;
      const project = policy.limits.probes;
      try {
        reserve({
          id: request.operationId,
          run: rootId,
          runs: request.runs,
          now: now(),
          operation: 'automatic',
          fingerprint: JSON.stringify([
            request.improvementId,
            request.repository,
            request.pipeline,
            request.policyRevision,
            rootId,
            request.planFingerprint,
            request.runs,
          ]),
          limits: {
            globalWindowRuns: global.per_window,
            projectWindowRuns: project.per_window,
            rootRuns: project.per_root,
            planRuns: project.per_experiment,
            globalConcurrency: global.concurrency,
            projectConcurrency: project.concurrency,
          },
        });
        return { admitted: true, admissionId: request.operationId };
      } catch (error) {
        if (error instanceof ProbeBudgetError)
          return { admitted: false, reason: { code: 'probe_budget', ...error.details } };
        throw error;
      }
    },
  };
}
