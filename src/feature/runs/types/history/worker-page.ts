import { allGroups, type RunState } from '../run.ts';
import type { ContinuationRecord } from '../../../agents/types/index.ts';
import {
  continuationContentRevision,
  continuationRenderRevision,
} from '../../../agents/types/index.ts';
import type { Attempt } from '../attempt.ts';
import type { Group } from '../group.ts';
import { continuationForAttempt } from '../continuation/delivery.ts';
import type { VerificationReceiptV1 } from '../verification/receipt.ts';

export const WORKER_PAGE_MIN_BYTES = 2048;
export const WORKER_PAGE_MAX_BYTES = 32768;
export const WORKER_CURSOR_MAX_LENGTH = 8192;

/** Direct entry into a rendered envelope, without replaying preceding rounds. */
export interface WorkerHistorySource {
  afterSeq: number;
  revision: string;
  index: number;
}

export interface WorkerHistoryRecord {
  kind: 'task' | 'attempt' | 'decision' | 'question' | 'receipt' | 'continuation';
  group: string | null;
  seq: number | null;
  /** Zero-based index within this source kind and group. */
  index: number;
  text: string;
  /** Matches the bounded render manifest; text is the exact JSON value, not a summary. */
  continuation?: {
    renderRevision: ReturnType<typeof continuationRenderRevision>;
    contentRevision: string;
    kind: ContinuationRecord['kind'];
    source: ContinuationRecord['source'];
  };
}

export interface WorkerHistoryPage {
  version: 1;
  scope: { run: string; group: string | null };
  revision: string;
  upperSeq: number;
  count: number;
  record: number;
  source: Omit<WorkerHistoryRecord, 'text'>;
  /** UTF-8 byte offsets in the serialized source record; end is exclusive. */
  range: { start: number; end: number; total: number };
  text: string;
  nextCursor: string | null;
  complete: boolean;
}

/** Canonical history only: no session secrets, daemon paths, advisory checkpoints or raw logs. */
export function workerHistoryRecords(state: RunState, slug: string | null): WorkerHistoryRecord[] {
  const records: WorkerHistoryRecord[] = [];
  const add = (
    kind: WorkerHistoryRecord['kind'],
    group: string | null,
    seq: number | null,
    value: unknown,
    index = 0,
  ) => records.push({ kind, group, seq, index, text: JSON.stringify(value) });
  add('task', null, null, { title: state.run.title, task: state.split?.task ?? null });
  for (const group of allGroups(state)) {
    if (slug !== null && group.slug !== slug) continue;
    add('task', group.slug, null, { title: group.title, task: group.task });
    for (const [index, attempt] of group.attempts.entries()) {
      records.push(...continuationRecords(state, group, attempt));
      add(
        'attempt',
        group.slug,
        attempt.seq,
        {
          seq: attempt.seq,
          stepId: attempt.stepId,
          specialist: attempt.specialist,
          generation: attempt.generation,
          round: attempt.round,
          status: attempt.status,
          report: attempt.report,
          input: {
            prompt: attempt.input.prompt,
            groupTitle: attempt.input.groupTitle,
            stepId: attempt.input.stepId,
            specialistName: attempt.input.specialistName,
            skills: attempt.input.skills,
            previous: attempt.input.previous,
            feedback: attempt.input.feedback,
            humanAnswer: attempt.input.humanAnswer,
            decisions: attempt.input.decisions,
            message: attempt.input.message,
            review: attempt.input.review,
          },
        },
        index,
      );
    }
    for (const [index, decision] of group.decisions.entries()) {
      add('decision', group.slug, decision.attemptSeq ?? null, decision, index);
    }
    if (group.question !== null || group.questions !== null) {
      add('question', group.slug, null, { question: group.question, questions: group.questions });
    }
    for (const [index, receipt] of (state.verificationReceipts ?? []).entries()) {
      if (receipt.runId !== state.run.id || receipt.groupId !== group.slug) continue;
      // A reload source for omitted check facts, not a second transcript or raw log.
      add('receipt', group.slug, receipt.attemptSeq, receiptValue(receipt), index);
    }
  }
  return records;
}

function receiptValue(receipt: VerificationReceiptV1) {
  return {
    receiptId: receipt.id,
    checkId: receipt.checkId,
    stepId: receipt.stepId,
    unitId: receipt.unitId,
    generation: receipt.generation,
    revision: receipt.revision,
    ...(receipt.planRevision === undefined ? {} : { planRevision: receipt.planRevision }),
    ...(receipt.unitRevision === undefined ? {} : { unitRevision: receipt.unitRevision }),
    inputRev: receipt.inputRev,
    scope: receipt.scope,
    outcome: receipt.status,
    startedAt: receipt.startedAt,
    endedAt: receipt.completion?.endedAt ?? null,
    exitCode: receipt.completion?.exitCode ?? null,
    signal: receipt.completion?.signal ?? null,
    logRef: receipt.logRef,
    reload: 'swarm_check_status and swarm_check_read_output with receiptId; never rerun to read',
  };
}

function continuationRecords(
  state: RunState,
  group: Group,
  attempt: Attempt,
): WorkerHistoryRecord[] {
  const envelope = continuationForAttempt(state, group, attempt);
  if (!envelope) return [];
  const renderRevision = continuationRenderRevision(envelope);
  return (envelope?.records ?? []).map((record, index) => ({
    kind: 'continuation',
    group: group.slug,
    seq: attempt.seq,
    index,
    text: JSON.stringify(record.value),
    continuation: {
      renderRevision,
      contentRevision: continuationContentRevision(record.value),
      kind: record.kind,
      source: record.source,
    },
  }));
}
