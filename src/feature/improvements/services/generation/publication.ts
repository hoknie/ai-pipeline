import { createHash } from 'node:crypto';
import { conflict, isAppError } from '../../../../platform/errors/index.ts';
import type { GenerationRepository } from '../../repositories/generation.ts';
import type { ProbeIntentsRepository } from '../../repositories/probe-intents.ts';
import type { Candidate, Hypothesis } from '../../types/entities.ts';
import type { GenerationIntent } from '../../types/generation-intent.ts';
import type { ImprovementState } from '../../types/state.ts';
import { canonical } from '../../types/canonical.ts';
import type { ImprovementStateService } from '../state.ts';
import { probeExperimentId } from '../automation/identity.ts';
import { candidateSuppression } from './suppression.ts';

function writeProbeIntent(
  probeIntents: ProbeIntentsRepository | undefined,
  state: ImprovementState,
  candidate: Candidate,
) {
  // The intention lives in the same transaction as the publication: a published candidate
  // without one, or an intention without a publication, cannot happen. Duplicates, suppressed
  // and cancelled publications write no intention — only a fresh publication does.
  probeIntents?.claim({
    id: `probe:${candidate.id}`,
    improvementId: state.id,
    candidateId: candidate.id,
    repository: state.repository,
    pipeline: state.pipeline,
    policyRevision: candidate.policyRevision,
    status: 'planned',
    plan: null,
    experimentId: probeExperimentId(`probe:${candidate.id}`),
    comparisonRef: null,
    reason: null,
    updatedAt: state.updatedAt,
  });
}

/** One snapshot identity, with a new evaluation only after a historical refusal. */
export function publishCandidate(
  stateService: ImprovementStateService,
  repository: GenerationRepository,
  state: ImprovementState,
  intent: GenerationIntent,
  candidate: Candidate,
  hypothesis: Hypothesis,
  threshold: number,
  probeIntents?: ProbeIntentsRepository,
) {
  const key = createHash('sha256')
    .update(canonical([state.repository, state.pipeline, candidate.baseDigest, candidate.diff]))
    .digest('hex');
  try {
    stateService.record(
      {
        ...state,
        expectedRevision: state.rev,
        eventId: `${intent.id}:candidate`,
        event: { type: 'candidate', entity: candidate },
      },
      () => {
        if (candidateSuppression(repository, hypothesis, threshold, intent.operation).blocked)
          throw conflict('improvements.candidate_suppressed', 'Candidate was rejected');
        const existing = repository.fingerprint(key);
        if (existing) {
          const rejected = repository.rejected().some((old) => old.id === existing.improvement_id);
          if (!rejected || !intent.previousDecisions?.length)
            throw conflict('improvements.candidate_duplicate', 'Candidate already exists');
          repository.writeReevaluation(key, candidate.id, intent);
        } else repository.writePublication(key, candidate.id, intent);
        writeProbeIntent(probeIntents, state, candidate);
      },
    );
  } catch (error) {
    if (isAppError(error) && error.code === 'improvements.candidate_suppressed') {
      const suppression = candidateSuppression(repository, hypothesis, threshold, intent.operation);
      stateService.record(
        {
          ...state,
          expectedRevision: state.rev,
          eventId: `${intent.id}:suppressed`,
          event: { type: 'fail', reason: { code: error.code } },
        },
        () =>
          repository.write({
            ...intent,
            previousDecisions: suppression.previousDecisions,
            status: 'suppressed',
            reason: error.code,
          }),
      );
      return;
    }
    if (!isAppError(error) || error.code !== 'improvements.candidate_duplicate') throw error;
    const existing = repository.fingerprint(key)!;
    stateService.record(
      {
        ...state,
        expectedRevision: state.rev,
        eventId: `${intent.id}:duplicate`,
        event: {
          type: 'wait',
          reason: { code: 'improvements.candidate_duplicate', scope: existing.candidate_id },
        },
      },
      () => {
        repository.writeSource(intent, existing.candidate_id);
        repository.write({ ...intent, status: 'duplicate', candidateId: existing.candidate_id });
      },
    );
  }
}
