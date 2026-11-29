import type { ImprovementPolicyPort } from '../ports/index.ts';
import type { HypothesisHandoffRepository } from '../repositories/handoff.ts';
import type { ImprovementStateService } from './state.ts';
import { validateEntity } from './validate.ts';
import type { Hypothesis } from '../types/entities.ts';
import type { ImprovementState } from '../types/index.ts';
import { isAppError } from '../../../platform/errors/index.ts';

/** Delivery is a stable transition, not a new user task or an agent invocation. */
export class HypothesisHandoffService {
  private readonly dependencies: {
    repository: HypothesisHandoffRepository;
    state: ImprovementStateService;
    policy: ImprovementPolicyPort;
    targetAvailable?: (hypothesis: Hypothesis) => boolean;
  };
  constructor(dependencies: HypothesisHandoffService['dependencies']) {
    this.dependencies = dependencies;
  }

  dispatch(): number {
    let delivered = 0;
    for (const current of this.dependencies.repository.pending()) {
      try {
        if (this.deliver(current)) delivered++;
      } catch (error) {
        // One unavailable configuration must not starve unrelated pending projects.
        if (!isAppError(error)) throw error;
      }
    }
    return delivered;
  }

  private deliver(current: ImprovementState): boolean {
    const { repository, state, policy, targetAvailable } = this.dependencies;
    const effective = policy.resolve(current);
    if (effective.mode !== 'automatic_probes' || effective.unavailableReason) return false;
    const hypothesis = current.entities.find((entity) => entity.kind === 'hypothesis');
    // Older historical entities are readable but are not new candidate input.
    if (!hypothesis || !('target' in hypothesis) || !hypothesis.target) return false;
    if (targetAvailable && !targetAvailable(hypothesis)) return false;
    validateEntity(hypothesis, {
      ...current,
      rev: hypothesis.rev,
      policyRevision: hypothesis.policyRevision,
      entities: current.entities.filter((entity) => entity.id !== hypothesis.id),
    });
    // Capability checks may run operator controls; re-read the durable inbox before dispatch.
    if (!repository.pending().some((item) => item.id === current.id && item.rev === current.rev))
      return false;
    state.record({
      ...current,
      eventId: `handoff:${hypothesis.id}`,
      expectedRevision: current.rev,
      policyRevision: effective.revision,
      event: { type: 'generate' },
      intent: {
        id: `prepare:${hypothesis.id}`,
        kind: 'generation',
        payload: { hypothesisId: hypothesis.id },
      },
    });
    return true;
  }
}
