import type { Ctx, Event } from '../events.ts';
import { findGroup } from '../../types/index.ts';
import { compareVerificationFingerprints } from '../../types/verification/fingerprint.ts';
import type { AttemptObservations } from '../../types/observations/model.ts';
import { currentReceipt, comparableReceipt } from './receipts.ts';
import { boundObservation } from './limits.ts';
import { emptyObservations } from './reduce.ts';
import type { Attempt } from '../../types/index.ts';

function evidenceStore(attempt: Attempt): AttemptObservations {
  if (attempt.observations) return attempt.observations;
  const o = emptyObservations('unknown-clock');
  o.coverage = 'partial';
  o.gaps = 1;
  return (attempt.observations = o);
}

function add(o: AttemptObservations, kind: (typeof o.progress)[number]['kind'], ref: string): void {
  if (o.progress.some((p) => p.kind === kind && p.ref === ref)) return;
  if (o.progress.length >= 128) {
    o.dropped++;
    o.coverage = 'partial';
    return;
  }
  o.progress.push({ kind, ref });
  boundObservation(o);
}

/** Only daemon-accepted canonical records, never an observation supplied by a worker. */
export function observeEvidence(m: Ctx, event: Event): void {
  if (!m.state.run.progressObservations) return;
  if (event.kind === 'verification_finished') {
    const receipts = m.state.verificationReceipts ?? [];
    const index = receipts.findIndex((r) => r.id === event.id);
    const r = receipts[index];
    const attempt =
      r && findGroup(m.state, r.groupId)?.attempts.find((a) => a.seq === r.attemptSeq);
    if (!r || !attempt || r.observationAccounted || !currentReceipt(r)) return;
    const o = evidenceStore(attempt);
    // Durable canonical record owns deduplication, including details omitted by quota.
    m.state.verificationReceipts = receipts.map((item, i) =>
      i === index ? { ...item, observationAccounted: true } : item,
    );
    const prior = receipts.slice(0, index).filter((p) => comparableReceipt(p, r));
    const previous = prior.at(-1);
    const previousError = previous?.completion?.failureFingerprint;
    const currentError = r.completion?.failureFingerprint;
    const changedCause =
      previous?.status === 'failed' &&
      r.status === 'failed' &&
      previousError?.parser === 1 &&
      currentError?.parser === 1 &&
      previousError.digest !== currentError.digest;
    const same =
      previous &&
      previous.status === r.status &&
      !changedCause &&
      compareVerificationFingerprints(previous.before, r.before).status === 'fresh';
    if (same) {
      // Count each receipt once, even when a terminal event is replayed.
      if (!o.repeatedReceipts.includes(index)) {
        if (o.repeatedReceipts.length >= 128) {
          o.dropped++;
          o.coverage = 'partial';
          return;
        }
        o.repeatedReceipts.push(index);
        o.activity.repeated_check = (o.activity.repeated_check ?? 0) + 1;
      }
      return;
    }
    add(o, 'receipt', `receipt:${index}`);
    if (changedCause) add(o, 'check_changed', `receipt:${index}`);
    // A changed state is not an improvement/quality judgement.
    if (previous?.status === 'failed' && r.status === 'passed')
      add(o, 'check_changed', `receipt:${index}`);
  }
  if (event.kind === 'commit_succeeded') {
    const group = findGroup(m.state, event.group);
    const a = group?.attempts.find((a) => a.seq === event.seq);
    if (!a || a.report?.handoff !== 'accepted') return;
    const o = evidenceStore(a);
    if (o.canonicalAckAccounted) return;
    o.canonicalAckAccounted = true;
    if (a.input.review?.role === 'implementation' && a.report.verdict === 'done')
      add(o, 'handoff', `attempt:${a.seq}`);
    for (const [index] of (a.report.review?.resolved ?? []).entries())
      add(o, 'finding_closed', `attempt:${a.seq}:resolved:${index}`);
  }
}
