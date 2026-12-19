import type {
  StepInput,
  ContinuationEnvelope,
  ContinuationRecord,
  HumanDecision,
} from '../../../agents/types/index.ts';
import type { Attempt } from '../attempt.ts';
import type { Group, Pending } from '../group.ts';
import type { Run } from '../run.ts';
import { singleUnitView } from '../unit/index.ts';

/** Rebuilding after receipt/ack/recovery reads current facts; it never advances the machine. */
export function projectContinuation(
  run: Run,
  group: Group,
  pending: Pending,
  input: StepInput,
  requirements: string,
  summary: (attempt: Attempt) => string,
  originalTask?: string,
  question: (decision: HumanDecision) => string = (decision) => decision.question,
): ContinuationEnvelope {
  const accepted = group.attempts.filter((a) => a.report?.handoff === 'accepted');
  // Only delivery provenance is persisted. Never rebuild an issued unit cursor from live
  // accounting or a later owner: its bytes are addressed by the worker's render manifest.
  const savedCursor = input.continuationEnvelope?.provenance.cursor;
  const cursor = cursorRecord(group, input, accepted.at(-1));
  if (savedCursor !== undefined) cursor.value = structuredClone(savedCursor);
  const latest = new Map<string, Attempt>();
  for (const attempt of group.attempts) {
    if (
      attempt.status === 'finished' &&
      attempt.report &&
      (!attempt.report.handoff || attempt.report.handoff === 'accepted') &&
      attempt.report.verdict !== 'needs_human'
    )
      latest.set(JSON.stringify([attempt.stepId, attempt.specialist]), attempt);
  }
  const records: ContinuationRecord[] = [
    ...requirementRecords(originalTask, group.task, requirements),
    ...group.decisions.map((decision, index): ContinuationRecord => ({
      kind: 'decision',
      source: { kind: 'decision', index },
      authority: 'canonical',
      value: { ...structuredClone(decision), question: question(decision) },
    })),
    cursor,
  ];
  if (input.review)
    records.push({
      kind: 'review',
      source: { kind: 'review' },
      authority: 'canonical',
      value: canonicalReview(input.review, group),
    });
  const repair = input.review?.role === 'implementation' && input.review.findings.length > 0;
  records.push(...advisoryRecords([...latest.values()], group, summary, repair));
  records.push(...humanMessages(group, pending));
  if (pending.feedback || pending.humanAnswer)
    records.push({
      kind: 'message',
      source: { kind: 'review' },
      authority: 'model-advisory',
      value: {
        feedback: input.feedback,
        humanAnswer: input.humanAnswer,
      },
    });
  return {
    version: 1,
    provenance: {
      channel: 'daemon',
      run: run.id,
      group: group.slug,
      step: input.stepId,
      afterSeq: group.attempts.at(-1)?.seq ?? 0,
      decisionCount: group.decisions.length,
      ...(savedCursor !== undefined || group.singleUnit
        ? { cursor: structuredClone(cursor.value) }
        : {}),
      generation: input.continuation?.generation ?? null,
      mode: input.continuation ? 'delta' : 'full',
    },
    records,
  };
}

/** Repeated session deliveries are one interruption; later steps must retain its exact constraint. */
function humanMessages(group: Group, pending: Pending): ContinuationRecord[] {
  const messages = new Map<string, ContinuationRecord>();
  const deliveries = [
    ...group.attempts.map((attempt) => ({ message: attempt.input.message, seq: attempt.seq })),
    { message: pending.message, seq: undefined },
  ];
  for (const { message, seq } of deliveries) {
    if (!message) continue;
    const key = JSON.stringify([message.at, message.text]);
    if (messages.has(key)) continue;
    messages.set(key, {
      kind: 'message',
      source: { kind: 'human-message', at: message.at, ...(seq === undefined ? {} : { seq }) },
      authority: 'canonical',
      value: structuredClone(message),
    });
  }
  return [...messages.values()];
}

function requirementRecords(
  original: string | undefined,
  group: string,
  instructions: string,
): ContinuationRecord[] {
  return [
    ...(original === undefined ? [] : [['original', original]]),
    ['group', group],
    ['instructions', instructions],
  ].map(([scope, value]) => ({
    kind: 'requirements',
    source: { kind: 'task', scope: scope as 'original' | 'group' | 'instructions' },
    authority: 'canonical',
    value,
  }));
}

function advisoryRecords(
  attempts: Attempt[],
  group: Group,
  summary: (attempt: Attempt) => string,
  repair: boolean,
): ContinuationRecord[] {
  return attempts.map((attempt) => ({
    kind: 'handoff',
    source: {
      kind: 'attempt',
      seq: attempt.seq,
      generation: attempt.generation,
      revision: structuredClone(attempt.input.review?.revision ?? null),
      age: (group.attempts.at(-1)?.seq ?? 0) - attempt.seq,
    },
    authority: 'model-advisory',
    value: {
      seq: attempt.seq,
      step: attempt.stepId,
      specialist: attempt.specialist,
      verdict: attempt.report!.verdict,
      summary: summary(attempt),
      accepted: attempt.report!.handoff === 'accepted',
      ...(!repair && attempt.report!.implementation
        ? {
            implementation: structuredClone(
              attempt.report!.finalImplementation ?? attempt.report!.implementation,
            ),
          }
        : {}),
      ...(attempt.report!.strategy ? { strategy: structuredClone(attempt.report!.strategy) } : {}),
    },
  }));
}

/** An assignment is daemon-owned; copied model assertions are not. */
function canonicalReview(review: NonNullable<StepInput['review']>, group: Group) {
  const marker = review.progressRecovery;
  const decision =
    marker && group.attempts.find((a) => a.seq === marker.sourceSeq)?.progressDecision;
  return structuredClone({
    role: review.role,
    ...(review.audit ? { audit: review.audit } : {}),
    ...(review.protocol
      ? { protocol: review.protocol, diff: review.diff, closedIds: review.closedIds }
      : {}),
    ...(marker && decision?.id === marker.decisionId
      ? {
          progressRecovery: {
            ...marker,
            reason: decision.reason,
            refs: decision.refs,
          },
        }
      : {}),
    reviewerStep: review.reviewerStep,
    revision: review.revision,
    findings: review.findings,
    requiredChecks: review.requiredChecks,
    verification: review.verification,
  });
}

function cursorRecord(group: Group, input: StepInput, last?: Attempt): ContinuationRecord {
  const unit = singleUnitView(group);
  return {
    kind: 'cursor',
    source: { kind: 'review' },
    authority: 'canonical',
    value: {
      planRevision: unit?.planRevision ?? null,
      unitRevision: unit?.unitRevision ?? null,
      currentUnit: unit?.unitId ?? null,
      ...(unit ? { inputRev: unit.inputRev, singleUnit: unit } : {}),
      nextUnfinished: null,
      unavailable: unit
        ? null
        : 'No structured accepted plan/unit cursor is recorded. Recovery strategies and markdown checkboxes are advisory, not an accepted plan.',
      currentStep: input.stepId,
      revision: input.review?.revision ?? null,
      lastAccepted: last
        ? { seq: last.seq, step: last.stepId, verdict: last.report!.verdict }
        : null,
      pendingHandoff: group.attempts
        .filter(
          (a) =>
            group.status === 'running' &&
            a === group.attempts.at(-1) &&
            a.status === 'finished' &&
            a.report?.handoff === 'committing',
        )
        .map((a) => a.seq),
      interruptedHandoff: group.attempts
        .filter((a) => a.status === 'failed' && a.report?.handoff === 'committing')
        .map((a) => ({ seq: a.seq, reason: a.reason })),
      openFindingIds: input.review?.findings.map((f) => f.id) ?? [],
    },
  };
}
