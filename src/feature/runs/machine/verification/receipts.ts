import { rejected } from '../../../../platform/errors/index.ts';
import { findGroup } from '../../types/run.ts';
import {
  classifyVerification,
  sameVerificationScope,
  type VerificationCompletion,
  type VerificationScope,
  type VerificationStart,
  type VerificationObservation,
} from '../../types/verification/receipt.ts';
import { compareVerificationFingerprints } from '../../types/verification/fingerprint.ts';
import { sameVerificationFacts } from '../../types/verification/equality.ts';
import { currentVerificationScope } from '../../types/verification/scope/current.ts';
import type { Ctx } from '../events.ts';
import { finalUnitContext } from '../../types/unit-plan/final.ts';
import {
  CHECK_ADMISSION_LIMIT,
  CHECK_TIMEOUT_MS,
  checkAdmissionKey,
  selectCheckAdmission,
} from '../../types/verification/admission.ts';

function fence(m: Ctx, scope: VerificationScope): void {
  const group = findGroup(m.state, scope.groupId);
  const attempt = group?.attempts.at(-1);
  if (
    scope.runId !== m.state.run.id ||
    !attempt ||
    attempt.seq !== scope.attemptSeq ||
    attempt.stepId !== scope.stepId ||
    attempt.generation !== scope.generation ||
    (attempt.status !== 'running' && !finalUnitContext(m.state, group!, attempt)) ||
    attempt.input.review?.verification?.v !== 1 ||
    scope.revision !== attempt.input.review.verification.revision ||
    !attempt.input.review.revision ||
    !sameVerificationScope(scope, {
      ...currentVerificationScope(m.state, group!, attempt),
      scope: scope.scope,
    })
  )
    throw rejected('verification observation has an obsolete or foreign fence');
}

export function verificationStarted(m: Ctx, start: VerificationStart): void {
  fence(m, start);
  const policy = findGroup(m.state, start.groupId)!.attempts.at(-1)!.input.review!.verification!;
  const definitions = policy.checks.filter((check) => check.id === start.checkId);
  const definition = definitions[0];
  if (
    definitions.length !== 1 ||
    !definition ||
    definition.source !== start.definition.source ||
    definition.revision !== start.definition.revision ||
    definition.cwd !== start.cwd ||
    !sameVerificationFacts(definition.argv, start.argv) ||
    definition.scope !== start.scope
  )
    throw rejected('verification invocation does not match approved catalog');
  if (
    start.v !== 1 ||
    start.provenance.channel !== 'daemon' ||
    !start.id ||
    !start.provenance.invocationId ||
    !start.provenance.eventId
  )
    throw rejected('invalid verification observation');
  const receipts = m.state.verificationReceipts ?? [];
  const existing = receipts.find(
    (r) => r.id === start.id || r.provenance.invocationId === start.provenance.invocationId,
  );
  if (existing) {
    const {
      completion: _completion,
      status: _status,
      observation: _observation,
      observationAccounted: _accounted,
      ...original
    } = existing;
    if (!sameVerificationFacts(original, start))
      throw rejected('conflicting verification invocation');
    return;
  }
  if (start.managed) {
    const key = checkAdmissionKey(start, start.checkId, start.definition.revision, start.before);
    const spent = receipts.filter(
      (r) => r.managed && r.groupId === start.groupId && r.attemptSeq === start.attemptSeq,
    ).length;
    if (
      start.managed.key !== key ||
      start.managed.ordinal !== spent + 1 ||
      spent >= CHECK_ADMISSION_LIMIT ||
      !Number.isFinite(start.managed.deadline) ||
      start.managed.deadline <= start.startedAt ||
      start.managed.deadline > start.startedAt + CHECK_TIMEOUT_MS ||
      selectCheckAdmission(receipts, start, key, start.managed.rerun)
    )
      throw rejected('invalid or duplicate managed check admission');
  }
  m.state.verificationReceipts = [
    ...receipts,
    { ...structuredClone(start), completion: null, status: 'running' },
  ];
}

export function verificationObserved(
  m: Ctx,
  id: string,
  scope: VerificationScope,
  observation: VerificationObservation,
): void {
  fence(m, scope);
  const receipt = m.state.verificationReceipts?.find((r) => r.id === id);
  if (!receipt || !sameVerificationScope(receipt, scope))
    throw rejected('unknown verification invocation');
  if (receipt.observation) {
    if (!sameVerificationFacts(receipt.observation, observation))
      throw rejected('conflicting verification observation');
    return;
  }
  if (
    receipt.completion ||
    !observation.facts.eventId ||
    observation.facts.eventId === receipt.provenance.eventId
  )
    throw rejected('invalid verification observation');
  m.state.verificationReceipts = m.state.verificationReceipts!.map((r) =>
    r.id === id ? { ...r, observation: structuredClone(observation) } : r,
  );
}

export function verificationFinished(
  m: Ctx,
  id: string,
  scope: VerificationScope,
  completion: VerificationCompletion,
): void {
  const receipt = m.state.verificationReceipts?.find((r) => r.id === id);
  // An enforced completion can retire its own writer. Only exact replay of
  // that terminal record remains valid after the fence closed.
  if (!receipt?.completion || m.state.run.implementationProgress?.mode !== 'enforce')
    fence(m, scope);
  if (!receipt || !sameVerificationScope(receipt, scope))
    throw rejected('unknown verification invocation');
  if (receipt.completion) {
    if (!sameVerificationFacts(receipt.completion, completion))
      throw rejected('conflicting verification completion');
    return;
  }
  if (!completion.eventId || completion.eventId === receipt.provenance.eventId)
    throw rejected('invalid verification completion event');
  if (completion.logRef !== null && completion.logRef !== receipt.logRef)
    throw rejected('verification completion changed log identity');
  if (receipt.observation) {
    const {
      after: _after,
      logRef: _ref,
      logDigest: _digest,
      logComplete: _complete,
      ...facts
    } = completion;
    if (
      !sameVerificationFacts(receipt.observation.facts, facts) ||
      (receipt.observation.losses.length > 0 && completion.logComplete)
    )
      throw rejected('conflicting verification observation');
  }
  const status = classifyVerification(
    receipt,
    completion,
    completion.after !== null &&
      compareVerificationFingerprints(receipt.before, completion.after).status === 'fresh',
  );
  m.state.verificationReceipts = m.state.verificationReceipts!.map((r) =>
    r.id === id ? { ...r, completion: structuredClone(completion), status } : r,
  );
}

/** Cleanup observation after revocation: cannot authorize execution or restore a fence. */
export function verificationInterrupted(
  m: Ctx,
  id: string,
  completion: VerificationCompletion,
): void {
  const receipt = m.state.verificationReceipts?.find((r) => r.id === id);
  if (!receipt || !receipt.managed) throw rejected('unknown managed verification invocation');
  if (receipt.completion) return;
  if (
    completion.after !== null ||
    completion.logRef !== receipt.logRef ||
    completion.logComplete ||
    !completion.eventId ||
    (receipt.observation
      ? !sameVerificationFacts(receipt.observation.facts, {
          eventId: completion.eventId,
          endedAt: completion.endedAt,
          exitCode: completion.exitCode,
          signal: completion.signal,
          timedOut: completion.timedOut,
          cancelled: completion.cancelled,
          ...(completion.failureFingerprint
            ? { failureFingerprint: completion.failureFingerprint }
            : {}),
        })
      : completion.exitCode !== null || completion.cancelled !== true)
  )
    throw rejected('invalid interrupted verification observation');
  m.state.verificationReceipts = m.state.verificationReceipts!.map((r) =>
    r.id === id
      ? {
          ...r,
          completion: structuredClone(completion),
          status: 'interrupted',
        }
      : r,
  );
}
