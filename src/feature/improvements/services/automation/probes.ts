import type {
  ImprovementAdmissionPort,
  ImprovementPolicyPort,
  ImprovementProbeExperimentsPort,
  ImprovementProbePlanPort,
} from '../../ports/index.ts';
import type { ProbeIntentsRepository } from '../../repositories/index.ts';
import type { ImprovementStateService } from '../state.ts';
import type {
  Candidate,
  ImprovementEntity,
  ImprovementReason,
  ImprovementState,
  ImprovementStage,
  ProbeIntent,
} from '../../types/index.ts';
import { probePlanFingerprint } from './identity.ts';
import { isAppError } from '../../../../platform/errors/index.ts';
import { recordProbeResult, recordProbeStart } from './probe-result.ts';
import { probeIssuanceHold } from './probe-hold.ts';
import { observeProbe } from './probe-observation.ts';
import { stopProbe } from './probe-stop.ts';

const TERMINAL: readonly ImprovementStage[] = [
  'accepted',
  'rejected',
  'insufficient',
  'unsafe',
  'cancelled',
  'stale',
  'failed',
];

export interface ProbeAutomationDependencies {
  suppressed?: (state: ImprovementState) => boolean;
  repository: ProbeIntentsRepository;
  state: ImprovementStateService;
  policy: ImprovementPolicyPort;
  plan: ImprovementProbePlanPort;
  experiments: ImprovementProbeExperimentsPort;
  admission: ImprovementAdmissionPort;
  now: () => number;
  log?: (message: string) => void;
}

/**
 * Drives published candidates into the existing probe executor and its result back into the
 * improvement. One bounded pass at a time: every spend rechecks the effective permissions, and
 * a refusal is written once as a reason instead of repeating the attempt.
 */
export class ProbeAutomationService {
  private readonly deps: ProbeAutomationDependencies;
  private tail: Promise<unknown> = Promise.resolve();

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work);
    this.tail = result.catch(() => undefined);
    return result;
  }

  constructor(deps: ProbeAutomationDependencies) {
    this.deps = deps;
  }

  /** Every pending intention once; a failure of one never starves the others. */
  async dispatch(signal: AbortSignal): Promise<void> {
    for (const intent of [
      ...this.deps.repository.pending(),
      ...this.deps.repository.observable(),
    ]) {
      if (signal.aborted) return;
      const record = this.deps.repository.get(intent.id);
      if (!record) continue;
      try {
        await this.serial(async () => {
          const latest = this.deps.repository.get(record.id);
          if (!latest) return;
          if (latest.status === 'cancelled' || latest.status === 'done') {
            await observeProbe(this.deps, latest);
          } else await this.advance(latest);
        });
      } catch (error) {
        this.deps.log?.(
          `improvement probes: ${intent.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /**
   * The authorized cancel of one improvement: terminal for it only, stops what still runs and
   * keeps the history, the measurements and the accepted reserve of the shared budget.
   */
  async cancel(improvementId: string): Promise<string[]> {
    return this.serial(() => this.cleanup(improvementId));
  }

  cancelCurrent(
    query: { repository: string; id: string },
    eventId: string,
    reason: ImprovementReason,
  ): Promise<string[]> {
    return this.serial(async () => {
      this.deps.state.cancelCurrent(query, eventId, reason);
      return this.cleanup(query.id);
    });
  }

  status(improvementId: string) {
    return this.deps.repository.byImprovement(improvementId).map((record) => ({
      id: record.id,
      status: record.status,
      experimentId: record.experimentId,
      reason: record.reason,
      admissionReason: record.admissionReason,
      spent: record.spent,
      runIds: record.runIds,
      comparisonRef: record.comparisonRef,
    }));
  }

  hold(experimentId: string): string | null {
    return probeIssuanceHold(this.deps, experimentId);
  }

  private async cleanup(improvementId: string): Promise<string[]> {
    const stopped: string[] = [];
    for (const intent of this.deps.repository.byImprovement(improvementId)) {
      if (intent.status === 'done' || intent.status === 'cancelled') continue;
      stopped.push(...(await stopProbe(this.deps, intent)));
      this.write({ ...intent, status: 'cancelled', reason: null });
    }
    return stopped;
  }

  private async advance(record: ProbeIntent): Promise<void> {
    const { state: service, suppressed } = this.deps;
    const state = this.state(record);
    if (state === null) return this.write({ ...record, status: 'cancelled', reason: null });
    if (state.stage === 'awaiting_decision')
      return this.write({
        ...record,
        status: 'done',
        comparisonRef: state.evaluation?.comparisonRef ?? record.comparisonRef,
      });
    if (TERMINAL.includes(state.stage)) return this.retire(record, state);
    const observed =
      state.stage !== 'evaluated' && (record.status === 'running' || record.status === 'admitted')
        ? await observeProbe(this.deps, record)
        : { record, outcome: null };
    record = observed.record;
    if (state.stage === 'paused' || state.stage === 'waiting') {
      return this.wait(record, state.reason?.code ?? state.stage);
    }
    const policy = this.deps.policy.resolve({
      repository: record.repository,
      pipeline: record.pipeline,
    });
    if (policy.mode !== 'automatic_probes' || policy.unavailableReason) {
      return this.wait(
        record,
        (typeof policy.unavailableReason === 'string'
          ? policy.unavailableReason
          : policy.unavailableReason?.code) ?? 'automatic_probes_disabled',
      );
    }
    if (state.stage === 'evaluated') {
      recordProbeResult(service, record, state, null, policy.revision, suppressed);
      return this.write({
        ...record,
        status: 'done',
        comparisonRef: state.evaluation!.comparisonRef,
      });
    }
    if (record.status === 'running') {
      if (!observed.outcome?.finished) return this.wait(record, 'probing');
      recordProbeResult(service, record, state, observed.outcome, policy.revision, suppressed);
      return this.write({
        ...record,
        status: 'done',
        comparisonRef: observed.outcome.comparisonRef,
        reason: observed.outcome.reason,
      });
    }
    const current = this.candidate(state, record.candidateId);
    if (
      !current ||
      (state.stage !== 'candidate' && !(state.stage === 'probing' && record.status === 'admitted'))
    )
      return this.wait(record, `stage:${state.stage}`);
    await this.prepare(record, state, current, policy.revision);
  }

  private async prepare(
    record: ProbeIntent,
    state: ImprovementState,
    candidate: Candidate,
    revision: string,
  ): Promise<void> {
    const prepared =
      record.plan ??
      (await this.deps.plan.prepare({ state, candidate, repetitions: PROBE_REPETITIONS }));
    if ('reason' in prepared) return this.wait(record, prepared.reason);
    // Pin before crossing the admission boundary: a lost response must reuse the same plan.
    if (!record.plan) {
      record = { ...record, plan: prepared };
      this.write(record);
    }
    const fingerprint = probePlanFingerprint([
      record.repository,
      record.pipeline,
      prepared.rootRunId,
      prepared,
    ]);
    const invalid = await this.deps.plan.verify?.({ state, candidate, plan: prepared });
    if (invalid) return this.wait(record, invalid.reason);
    const result = await this.deps.admission.reserve({
      improvementId: record.improvementId,
      operationId: record.experimentId,
      repository: record.repository,
      pipeline: record.pipeline,
      policyRevision: record.policyRevision,
      authorizationRevision: revision,
      changeKind: candidate.provenance?.target.changeKind,
      rootRunId: prepared.rootRunId,
      planFingerprint: fingerprint,
      runs: prepared.repetitions * 2,
    });
    if (!result.admitted) {
      if (
        record.reason === reasonText(result.reason) &&
        JSON.stringify(record.admissionReason) === JSON.stringify(result.reason)
      )
        return;
      this.write({ ...record, reason: reasonText(result.reason), admissionReason: result.reason });
      return;
    }
    const admitted = {
      ...record,
      status: 'admitted' as const,
      plan: prepared,
      reason: null,
      admissionReason: undefined,
    };
    this.write(admitted);
    await this.launch(admitted, state, revision);
  }

  private async launch(
    record: ProbeIntent,
    state: ImprovementState,
    revision: string,
  ): Promise<void> {
    if (!record.plan) return this.wait(record, 'plan_missing');
    // An operator cancel between the reserve and here must not start the paid plan.
    const latest = this.deps.repository.get(record.id);
    if (!latest || latest.status === 'cancelled' || latest.status === 'done') return;
    if (state.stage === 'candidate') {
      recordProbeStart(this.deps.state, record, state, revision);
    }
    const started = await this.deps.experiments.start({
      id: record.experimentId,
      repository: record.repository,
      pipeline: record.pipeline,
      plan: record.plan,
      fingerprint: probePlanFingerprint([
        record.repository,
        record.pipeline,
        record.plan.rootRunId,
        record.plan,
      ]),
    });
    this.write({ ...record, status: 'running', runIds: started.runIds, reason: null });
  }

  /** A terminal improvement retires its intention: cancelled experiments keep their history. */
  private async retire(record: ProbeIntent, state: ImprovementState): Promise<void> {
    if (state.stage === 'cancelled') {
      await this.cleanup(record.improvementId);
      return;
    }
    if (
      state.evaluation &&
      ['accepted', 'rejected', 'insufficient', 'unsafe'].includes(state.stage)
    ) {
      this.write({ ...record, status: 'done', comparisonRef: state.evaluation.comparisonRef });
      return;
    }
    await stopProbe(this.deps, record);
    this.write({ ...record, status: 'cancelled', reason: state.reason?.code ?? null });
  }

  private wait(record: ProbeIntent, reason: string | null): void {
    if (record.reason === reason) return;
    this.write({ ...record, reason, admissionReason: undefined, updatedAt: this.deps.now() });
  }

  private write(record: ProbeIntent): void {
    const latest = this.deps.repository.get(record.id);
    if (latest && (latest.status === 'cancelled' || latest.status === 'done')) return;
    this.deps.repository.write({ ...record, updatedAt: this.deps.now() });
  }

  private state(record: ProbeIntent): ImprovementState | null {
    try {
      return this.deps.state.show({ repository: record.repository, id: record.improvementId })
        .state;
    } catch (error) {
      if (isAppError(error) && error.code === 'improvements.missing') return null;
      throw error;
    }
  }

  private candidate(state: ImprovementState, candidateId: string): Candidate | null {
    const entity = state.entities.find(
      (item): item is Extract<ImprovementEntity, { kind: 'candidate' }> =>
        item.kind === 'candidate' && item.id === candidateId,
    );
    return entity ?? null;
  }
}

/** Two variants with six repetitions: one full deciding experiment, never a shorter bypass. */
export const PROBE_REPETITIONS = 6;

function reasonText(reason: ImprovementReason): string {
  const parts = [reason.code, ...(reason.scope === undefined ? [] : [reason.scope])];
  for (const key of ['limit', 'used', 'requested'] as const)
    if (reason[key] !== undefined) parts.push(`${key} ${reason[key]}`);
  return parts.join(' ');
}
