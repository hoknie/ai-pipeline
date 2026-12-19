import { randomUUID } from 'node:crypto';
import { rejected } from '../../../../platform/errors/index.ts';
import type { Attempt, Group, RunState } from '../../types/index.ts';
import type { VerificationLogsPort } from '../../ports/index.ts';
import {
  CHECK_ADMISSION_LIMIT,
  CHECK_TIMEOUT_MS,
  checkAdmissionKey,
  selectCheckAdmission,
  type CheckRerun,
} from '../../types/verification/admission.ts';
import type { VerificationInputOptions } from '../effects/verification-inputs/index.ts';
import { collectVerificationInputs } from '../effects/verification-inputs/index.ts';
import type { RunEngine } from '../engine.ts';
import { verificationLogScope, verificationScope } from './context.ts';
import { approveVerificationInputs, verificationInvocationPaths } from './inputs.ts';
import type { VerificationRequest } from './service.ts';
import { verificationInputRevisions } from '../../types/verification/scope/current.ts';
import { assertFinalSubmission } from './unit-plan/submission.ts';
import { finalCheckRerun } from './unit-plan/final.ts';
import type { OperatorEngineCommit } from '../engine/operator.ts';

interface ManagedVerificationStart {
  rerun?: CheckRerun;
  retryFinal?: boolean;
  timeoutMs?: number;
  checkPreparation?(): void;
  operatorCommit?(receiptId: string): OperatorEngineCommit;
}

interface BeginDependencies {
  engine: Pick<RunEngine, 'apply'>;
  logs(): VerificationLogsPort;
  now(): number;
}

interface BeginAttempt {
  state: RunState;
  group: Group;
  attempt: Attempt;
}

function previousInvocation({ state, group, attempt }: BeginAttempt, request: VerificationRequest) {
  const previous = state.verificationReceipts?.find(
    (receipt) => receipt.provenance.invocationId === request.invocationId,
  );
  if (
    previous &&
    (previous.provenance.eventId !== request.eventId ||
      previous.checkId !== request.checkId ||
      previous.attemptSeq !== attempt.seq ||
      previous.groupId !== group.slug)
  )
    throw rejected('conflicting verification invocation');
  return previous;
}

function managedStart(
  key: string,
  startedAt: number,
  spent: number,
  managed?: { rerun?: CheckRerun; timeoutMs?: number },
) {
  return managed
    ? {
        managed: {
          key,
          deadline: startedAt + Math.min(CHECK_TIMEOUT_MS, managed.timeoutMs ?? CHECK_TIMEOUT_MS),
          ordinal: spent + 1,
          ...(managed.rerun ? { rerun: managed.rerun } : {}),
        },
      }
    : {};
}

function priorManagedCheck(
  state: RunState,
  scope: Parameters<typeof selectCheckAdmission>[1],
  key: string,
  managed: ManagedVerificationStart | undefined,
) {
  if (!managed) return;
  const existing = selectCheckAdmission(
    state.verificationReceipts ?? [],
    scope,
    key,
    managed.rerun,
  );
  // An operator acknowledgment can only be replayed from the command ledger.
  if (existing && managed.operatorCommit)
    throw rejected('a check rerun already exists for this receipt');
  if (existing) return { id: existing.id, logRef: existing.logRef, created: false };
}

/** Caller holds engine.serial and has resolved the current attempt fence. */
export async function beginVerification(
  dependencies: BeginDependencies,
  context: BeginAttempt,
  request: VerificationRequest,
  options: VerificationInputOptions,
  redaction: { secrets: readonly string[]; redactionSafe: boolean },
  managed?: ManagedVerificationStart,
): Promise<{ id: string; logRef: string; created?: boolean }> {
  const { state, group, attempt } = context;
  const policy = attempt.input.review?.verification;
  const definition = policy?.checks.find((check) => check.id === request.checkId);
  if (!policy || !definition || !attempt.input.review?.revision)
    throw rejected('verification requires an approved snapshot catalog');
  const resolvedCwd = await approveVerificationInputs(
    state,
    group,
    options,
    definition.cwd,
    definition.argv,
  );
  const invocationPaths = verificationInvocationPaths(options);
  const previous = previousInvocation(context, request);
  if (previous) return { id: previous.id, logRef: previous.logRef };
  const before = await collectVerificationInputs(
    {
      ...options,
      ...verificationInputRevisions(verificationScope(state, group, attempt)),
    },
    managed?.checkPreparation,
  );
  managed?.checkPreparation?.();
  const scope = { ...verificationScope(state, group, attempt), scope: definition.scope };
  if (scope.scope === 'final') await assertFinalSubmission(state, group, attempt, options);
  const key = checkAdmissionKey(scope, definition.id, definition.revision, before);
  if (managed?.retryFinal && !managed.rerun)
    managed = { ...managed, rerun: finalCheckRerun(state, scope, key) };
  const existing = priorManagedCheck(state, scope, key, managed);
  if (existing) return existing;
  const spent = (state.verificationReceipts ?? []).filter(
    (receipt) =>
      receipt.managed && receipt.groupId === group.slug && receipt.attemptSeq === attempt.seq,
  ).length;
  if (managed && spent >= CHECK_ADMISSION_LIMIT) throw rejected('managed check budget exhausted');
  const provenance = {
    channel: 'daemon' as const,
    invocationId: request.invocationId,
    eventId: request.eventId,
  };
  const logs = dependencies.logs();
  const logRef = await logs.begin(verificationLogScope({ ...scope, provenance }), redaction);
  const startedAt = dependencies.now();
  const start = {
    ...scope,
    v: 1 as const,
    id: randomUUID(),
    checkId: definition.id,
    definition: { source: definition.source, revision: definition.revision },
    argv: [...definition.argv],
    cwd: definition.cwd,
    resolvedCwd,
    invocationPaths,
    before,
    logRef,
    provenance,
    startedAt,
    ...managedStart(key, startedAt, spent, managed),
  };
  try {
    managed?.checkPreparation?.();
    await dependencies.engine.apply(
      state,
      { kind: 'verification_started', start },
      managed?.operatorCommit?.(start.id),
    );
  } finally {
    // A publication or release error after the write must not remove a committed log.
    if (!state.verificationReceipts?.some((receipt) => receipt.id === start.id))
      logs.discardUnused(logRef);
  }
  return { id: start.id, logRef, ...(managed ? { created: true } : {}) };
}
