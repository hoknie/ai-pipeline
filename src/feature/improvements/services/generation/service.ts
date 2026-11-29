import { createHash } from 'node:crypto';
import { isAppError } from '../../../../platform/errors/index.ts';
import type { GenerationPreparationPort } from '../../ports/generation-preparation.ts';
import type { GenerationRepository } from '../../repositories/generation.ts';
import type { Candidate, Hypothesis } from '../../types/entities.ts';
import type { GenerationIntent } from '../../types/generation-intent.ts';
import type { ImprovementState } from '../../types/state.ts';
import { canonical } from '../../types/canonical.ts';
import type { ImprovementStateService } from '../state.ts';
import type { GenerationCallService } from './call.ts';
import { buildCandidateSnapshots, validateCandidateProvenance } from './snapshots.ts';
import { candidateSuppression, suppressionOperation } from './suppression.ts';
import { publishCandidate } from './publication.ts';
import { PublicationFailure } from './publication-failure.ts';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

/** Consumes only durable prepare intents. Never starts probes or writes project files. */
export class GenerationService {
  private readonly deps: {
    repository: GenerationRepository;
    state: ImprovementStateService;
    call: GenerationCallService;
    preparation?: GenerationPreparationPort;
  };
  constructor(deps: GenerationService['deps']) {
    this.deps = deps;
  }

  get(hypothesisId: string) {
    return this.deps.repository.get(`prepare:${hypothesisId}`);
  }
  recover() {
    return this.deps.call.recover();
  }

  async dispatch(signal?: AbortSignal): Promise<void> {
    if (!this.deps.preparation) return;
    for (const state of this.deps.repository.pending()) {
      if (signal?.aborted) return;
      const hypothesis = state.entities.find((entity) => entity.kind === 'hypothesis');
      if (!hypothesis?.target) continue;
      try {
        await this.prepare(state, hypothesis, signal);
      } catch (error) {
        // Storage failure is not a rejected operation. Keep the paid response reusable.
        if (error instanceof PublicationFailure) throw error.cause;
        const current = this.current(state);
        if (current.stage === 'generating') {
          const code = isAppError(error)
            ? (error.code ?? 'improvements.generation_invalid')
            : 'improvements.generation_invalid';
          const old = this.get(hypothesis.id);
          const intent = old && {
            ...old,
            detail: error instanceof Error ? error.message : String(error),
          };
          if (intent && !this.fresh(hypothesis, intent))
            this.finish(current, intent, 'stale', 'improvements.generation_stale');
          else if (intent) this.finish(current, intent, 'failed', code);
          else this.stop(current, 'failed', code);
        }
      }
    }
  }

  private async prepare(state: ImprovementState, hypothesis: Hypothesis, signal?: AbortSignal) {
    const { repository, preparation, call } = this.deps;
    const port = preparation!;
    const policy = port.policy(hypothesis);
    if (policy.revision !== state.policyRevision)
      return this.stop(state, 'stale', 'improvements.generation_policy_stale');
    if (!policy.allowed)
      return this.stop(state, 'failed', policy.reason ?? 'improvements.generation_not_allowed');
    const suppression = candidateSuppression(repository, hypothesis, policy.minRoots);
    let intent = repository.get(`prepare:${hypothesis.id}`);
    if (intent && intent.status !== 'prepared') return;
    if (!intent)
      intent = repository.claim({
        id: `prepare:${hypothesis.id}`,
        improvementId: state.id,
        hypothesisId: hypothesis.id,
        policyRevision: policy.revision,
        base: port.baseline(hypothesis),
        status: 'prepared',
        previousDecisions: suppression.previousDecisions,
      });
    if (intent.policyRevision !== policy.revision)
      return this.finish(state, intent, 'stale', 'improvements.generation_policy_stale');
    if (suppression.blocked)
      return this.finish(state, intent, 'suppressed', 'improvements.candidate_suppressed');
    if (!this.fresh(hypothesis, intent))
      return this.finish(state, intent, 'stale', 'improvements.generation_stale');
    const result = await call.run(
      {
        id: intent.id,
        repository: state.repository,
        pipeline: state.pipeline,
        policyRevision: intent.policyRevision,
        selection: policy.selection,
        patternId: hypothesis.patternId!,
        facts: {},
        hypothesis,
        baseSnapshot: intent.base.snapshot,
        generationContext: intent.base.context,
      },
      signal,
      () => this.guard(state, hypothesis, intent!),
    );
    const current = this.current(state);
    if (current.stage !== 'generating') return;
    if (signal?.aborted) return;
    if (!this.guard(state, hypothesis, intent))
      return this.finish(current, intent, 'stale', 'improvements.generation_stale');
    if (result.status === 'unavailable')
      return this.finish(
        current,
        intent,
        'failed',
        result.reason?.code ?? 'improvements.generation_unavailable',
      );
    if (result.status === 'refused') {
      repository.write({ ...intent, reason: result.reason?.code });
      return;
    }
    if (result.status === 'prepared' || result.status === 'running') return;
    if (result.status !== 'completed')
      return this.finish(
        current,
        intent,
        'failed',
        result.reason?.code ?? 'improvements.generation_unknown',
      );
    await this.materialize(current, hypothesis, intent, result.response, policy.minRoots, signal);
  }

  private async materialize(
    current: ImprovementState,
    hypothesis: Hypothesis,
    intent: GenerationIntent,
    response: unknown,
    threshold: number,
    signal?: AbortSignal,
  ) {
    const { repository, preparation: port } = this.deps;
    const output = port!.validate(response);
    const operationSuppression = candidateSuppression(
      repository,
      hypothesis,
      threshold,
      output.operation,
    );
    intent = {
      ...intent,
      operation: output.operation,
      previousDecisions: operationSuppression.previousDecisions,
    };
    try {
      repository.write(intent);
    } catch (error) {
      throw new PublicationFailure(error);
    }
    if (operationSuppression.blocked)
      return this.finish(current, intent, 'suppressed', 'improvements.candidate_suppressed');
    if (output.operation.kind !== hypothesis.target!.changeKind)
      return this.finish(current, intent, 'failed', 'improvements.generation_kind');
    const snapshot = await port!.materialize(hypothesis, intent.base, output.operation);
    if (signal?.aborted) return;
    if (!this.guard(current, hypothesis, intent))
      return this.finish(current, intent, 'stale', 'improvements.generation_stale');
    intent = {
      ...intent,
      previousDecisions: candidateSuppression(repository, hypothesis, threshold, output.operation)
        .previousDecisions,
    };
    const candidate = this.candidate(current, hypothesis, intent, snapshot, output.operation);
    validateCandidateProvenance(candidate, hypothesis);
    try {
      publishCandidate(
        this.deps.state,
        repository,
        current,
        intent,
        candidate,
        hypothesis,
        threshold,
      );
    } catch (error) {
      throw new PublicationFailure(error);
    }
  }

  private candidate(
    state: ImprovementState,
    hypothesis: Hypothesis,
    intent: GenerationIntent,
    result: string,
    operation: NonNullable<Candidate['provenance']>['operation'],
  ): Candidate {
    return {
      repository: hypothesis.repository,
      pipeline: hypothesis.pipeline,
      improvementId: hypothesis.improvementId,
      sourceVersions: hypothesis.sourceVersions,
      sourceRootIds: hypothesis.sourceRootIds,
      kind: 'candidate',
      id: `candidate:${digest(intent.id)}`,
      hypothesisId: hypothesis.id,
      rev: state.rev + 1,
      policyRevision: intent.policyRevision,
      ...buildCandidateSnapshots(intent.base.snapshot, result),
      provenance: {
        operation,
        target: hypothesis.target!,
        baselineVersions: { ...hypothesis.sourceVersions, harness: intent.base.version },
        evidence: hypothesis.sourceIds!,
        expectedSignal: hypothesis.expectedSignal,
        generator: {
          id: intent.id,
          model: this.deps.call.model(intent.id) ?? 'unknown',
          attempt: 1,
          schemaVersion: 1,
          policyRevision: intent.policyRevision,
        },
        previousDecisions: intent.previousDecisions ?? [],
      },
    };
  }

  private fresh(hypothesis: Hypothesis, intent: GenerationIntent): boolean {
    try {
      const version = this.deps.preparation!.baseline(hypothesis).version;
      return (
        version === intent.base.version &&
        (!hypothesis.sourceVersions.harness || hypothesis.sourceVersions.harness === version)
      );
    } catch {
      // A removed or now-invalid dependency is drift, not permission to rebuild the base.
      return false;
    }
  }

  private guard(
    state: ImprovementState,
    hypothesis: Hypothesis,
    intent: GenerationIntent,
  ): boolean {
    const current = this.current(state);
    try {
      const policy = this.deps.preparation!.policy(hypothesis);
      return (
        current.stage === 'generating' &&
        current.rev === state.rev &&
        policy.allowed &&
        policy.revision === intent.policyRevision &&
        this.fresh(hypothesis, intent)
      );
    } catch {
      return false;
    }
  }

  private current(state: ImprovementState) {
    return this.deps.state.show(state).state;
  }

  private finish(
    state: ImprovementState,
    intent: GenerationIntent,
    status: 'failed' | 'stale' | 'suppressed',
    code: string,
  ) {
    this.stop(state, status === 'stale' ? 'stale' : 'failed', code, () => {
      this.deps.repository.write({ ...intent, status, reason: code });
      const hypothesis = state.entities.find((entity) => entity.kind === 'hypothesis');
      if (
        status === 'failed' &&
        hypothesis?.patternId &&
        this.deps.call.get(intent.id)?.status === 'completed'
      )
        this.deps.repository.writeSuppression(
          `${intent.id}:refused`,
          canonical([state.repository, state.pipeline]),
          hypothesis.patternId,
          suppressionOperation(hypothesis, intent.operation ?? { invalidOutput: true }),
          hypothesis.evidenceRootIds ?? hypothesis.sourceRootIds,
        );
    });
  }

  private stop(
    state: ImprovementState,
    status: 'failed' | 'stale',
    code: string,
    write?: () => void,
  ) {
    let revision = state.policyRevision;
    const hypothesis = state.entities.find((entity) => entity.kind === 'hypothesis');
    try {
      if (hypothesis) revision = this.deps.preparation!.policy(hypothesis).revision || revision;
    } catch {
      /* Safe controls remain available when configuration is broken. */
    }
    this.deps.state.record(
      {
        ...state,
        policyRevision: revision,
        expectedRevision: state.rev,
        eventId: `prepare:${state.id}:${status}`,
        event: { type: status === 'stale' ? 'stale' : 'fail', reason: { code } },
      },
      write,
    );
  }
}
