import type { Event } from '../../machine/index.ts';
import { findGroup, type RunState } from '../../types/index.ts';
import type { VerificationReceiptV1 } from '../../types/verification/receipt.ts';
import { collectVerificationInputs } from '../effects/verification-inputs/index.ts';
import type { VerificationPreflight } from '../engine.ts';
import { verificationScope, type VerificationInputLease } from './context.ts';
import { intactVerificationLog } from './integrity.ts';
import { approveVerificationInputs } from './inputs.ts';
import type { RunVerificationDependencies } from './service.ts';
import { verificationInputRevisions } from '../../types/verification/scope/current.ts';
import { verificationReportEvent } from './report-inputs/event.ts';
import { assertFinalSubmission } from './unit-plan/submission.ts';

/** A supplied lease belongs to the commit handoff and outlives this individual preflight. */
export async function prepareVerificationReport(
  dependencies: RunVerificationDependencies,
  state: RunState,
  event: Event,
  suppliedLease?: VerificationInputLease,
): ReturnType<VerificationPreflight['prepare']> {
  const normalized = verificationReportEvent(state, event);
  if (!normalized) return undefined;
  event = normalized;
  if (
    !['report', 'attempt_exited', 'commit_succeeded', 'unit_final_finished'].includes(event.kind) ||
    !('group' in event) ||
    !('seq' in event)
  )
    return undefined;
  const group = findGroup(state, event.group);
  const attempt = group?.attempts.find((a) => a.seq === event.seq);
  const policy = attempt?.input.review?.verification;
  if (!group || !attempt || !policy || attempt.input.review?.role !== 'implementation')
    return undefined;
  if (group.attempts.at(-1) !== attempt || group.status !== 'running') return undefined;
  if (
    event.kind === 'attempt_exited' &&
    (event.exit.failure !== null || attempt.status !== 'running')
  )
    return undefined;
  const report = event.kind === 'report' ? event.report : attempt.report;
  if (!report || report.verdict !== 'done') return undefined;
  const ids = new Set(
    event.kind === 'unit_final_finished'
      ? event.receiptIds
      : (report.implementation?.checks.flatMap((check) =>
          'receiptId' in check ? [check.receiptId] : [],
        ) ?? []),
  );
  const receipts = state.verificationReceipts ?? [];
  const current: Record<string, VerificationReceiptV1['before']> = {};
  const intactLogRefs: string[] = [];
  let lease = suppliedLease;
  try {
    if (ids.size && !lease) lease = await dependencies.inputs?.acquire(state, group, attempt);
    for (const receipt of receipts.filter(
      (r) => ids.has(r.id) && r.groupId === group.slug && r.attemptSeq === attempt.seq,
    )) {
      if (lease) {
        const options = lease.options(receipt);
        if (event.kind === 'unit_final_finished')
          await assertFinalSubmission(state, group, attempt, options);
        await approveVerificationInputs(state, group, options, receipt.cwd, receipt.argv);
        current[receipt.id] = await collectVerificationInputs({
          ...options,
          argv: receipt.argv,
          cwd: receipt.cwd,
          ...verificationInputRevisions(verificationScope(state, group, attempt)),
        });
      }
      if (dependencies.logs && (await intactVerificationLog(dependencies.logs, receipt)))
        intactLogRefs.push(receipt.logRef);
    }
  } catch {
    if (!suppliedLease) await lease?.release();
    lease = undefined;
    for (const id of Object.keys(current)) delete current[id];
    intactLogRefs.length = 0;
  }
  return {
    context: {
      policy,
      scope: verificationScope(state, group, attempt),
      receipts,
      current,
      intactLogRefs,
    },
    release: () => (suppliedLease ? undefined : lease?.release()),
  };
}
