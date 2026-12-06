import type { ProbeBackfillRepository } from '../../repositories/probe-backfill.ts';
import type { ProbeIntentsRepository } from '../../repositories/probe-intents.ts';
import { probeExperimentId } from './identity.ts';

/** Inbox migration only: current consent and immutable inputs are checked by dispatch before spend. */
export class ProbeBackfillService {
  private readonly source: ProbeBackfillRepository;
  private readonly intents: ProbeIntentsRepository;

  constructor(source: ProbeBackfillRepository, intents: ProbeIntentsRepository) {
    this.source = source;
    this.intents = intents;
  }

  recover(): number {
    const missing = this.source.missing();
    for (const { state, candidate } of missing) {
      const eligible =
        ['candidate', 'paused', 'waiting'].includes(state.stage) &&
        !state.entities.some((entity) => entity.kind === 'experiment');
      this.intents.claim({
        id: `probe:${candidate.id}`,
        improvementId: state.id,
        candidateId: candidate.id,
        repository: state.repository,
        pipeline: state.pipeline,
        policyRevision: candidate.policyRevision,
        status: eligible ? 'planned' : 'cancelled',
        plan: null,
        experimentId: probeExperimentId(`probe:${candidate.id}`),
        comparisonRef: null,
        reason: eligible
          ? 'recovered_candidate_pending_validation'
          : `recovery_skipped:${state.stage}`,
        updatedAt: state.updatedAt,
      });
    }
    return missing.length;
  }
}
