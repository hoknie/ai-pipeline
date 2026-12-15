import type { ImplementationProgressDecision as Decision } from '../../types/observations/decision.ts';
import type { VerificationReceiptV1 as Receipt } from '../../types/verification/receipt.ts';
import { compareVerificationFingerprints } from '../../types/verification/fingerprint.ts';
import { comparableReceipt, currentReceipt } from './receipts.ts';
import { sameVerificationScope } from '../../types/verification/receipt.ts';

type Basis = Omit<Decision, 'id'>;
const action = {
  progress: 'continue',
  infra: 'normal_failure_path',
  unknown: 'diagnose',
  'repeated-error': 'recovery',
} as const;
export function basis(kind: Decision['class'], reason: string, refs: string[]): Basis {
  return { class: kind, reason, refs, action: action[kind] };
}

function signature(r: Receipt): string | undefined {
  const f = r.completion?.failureFingerprint;
  return f?.parser === 1 && /^[a-f0-9]{64}$/.test(f.digest) ? f.digest : undefined;
}

function receiptBasis(
  receipts: Receipt[],
  index: number,
  threshold: number,
  afterSeq: number,
): Basis {
  const r = receipts[index]!;
  const ref = `receipt:${index}`;
  if (!currentReceipt(r))
    return basis(
      'unknown',
      `A stable check outcome for ${r.checkId} on verified inputs is unavailable.`,
      [ref],
    );
  if (r.status === 'passed')
    return basis('progress', `Check ${r.checkId} passed on verified inputs.`, [ref]);
  const cause = signature(r);
  if (!cause)
    return basis('unknown', `Check ${r.checkId} failed without a known cause fingerprint.`, [ref]);

  // Locate this episode, then retain its first independent witnesses (at most stagnantRounds + 1).
  let first = index;
  for (let i = index - 1; i >= 0; i--) {
    const p = receipts[i]!;
    if (
      p.runId !== r.runId ||
      p.groupId !== r.groupId ||
      p.stepId !== r.stepId ||
      p.unitId !== r.unitId ||
      p.checkId !== r.checkId ||
      p.scope !== r.scope
    )
      continue;
    if (p.attemptSeq <= afterSeq || !comparableReceipt(p, r) || p.inputRev !== r.inputRev) break;
    if (p.completion!.endedAt > receipts[first]!.startedAt) break;
    if (compareVerificationFingerprints(p.before, r.before).status !== 'fresh') {
      if (first === index)
        return basis(
          'unknown',
          'Verified inputs changed; the previous outcome does not establish a repeat or a fix.',
          [`receipt:${i}`, ref],
        );
      break;
    }
    if (p.status !== 'failed' || signature(p) !== cause) {
      if (first === index && p.status === 'failed' && signature(p))
        return basis(
          'unknown',
          'The verified failure cause changed; improvement is not established.',
          [`receipt:${i}`, ref],
        );
      break;
    }
    first = i;
  }
  const refs: string[] = [];
  const invocations = new Set<string>();
  const exits = new Set<string>();
  for (let i = first; i <= index; i++) {
    const p = receipts[i]!;
    if (p.runId !== r.runId || !comparableReceipt(p, r)) continue;
    const invocation = p.provenance.invocationId;
    const exit = p.completion?.eventId;
    if (!invocation || !exit || invocations.has(invocation) || exits.has(exit)) continue;
    invocations.add(invocation);
    exits.add(exit);
    refs.push(`receipt:${i}`);
    if (refs.length > threshold)
      return basis(
        'repeated-error',
        `Check ${r.checkId} reproduced cause ${cause} on verified inputs. Inspect the fixture prerequisites and preserve the production criteria.`,
        refs,
      );
  }
  return basis(
    'unknown',
    `Check ${r.checkId} failed; inspect the fixture prerequisites and the reported cause before changing production code.`,
    refs.length ? refs : [ref],
  );
}

/** One projection over the current catalog. An unrelated pass cannot resolve another check. */
export function receiptDecision(
  receipts: Receipt[],
  index: number,
  threshold: number,
  afterSeq: number,
  catalog: readonly { id: string; revision: string; source: string; scope: Receipt['scope'] }[],
): Basis {
  const current = receipts[index]!;
  // Receipts are appended on start. A delayed completion cannot rewind a newer terminal result.
  const latest = receipts.findLastIndex(
    (r) =>
      r.status !== 'running' &&
      !!r.completion &&
      r.checkId === current.checkId &&
      sameVerificationScope(r, current),
  );
  let result = receiptBasis(receipts, latest < 0 ? index : latest, threshold, afterSeq);
  for (const check of catalog) {
    if (result.class === 'repeated-error') break;
    if (check.id === current.checkId) continue;
    const last = receipts.findLastIndex(
      (r) =>
        r.status !== 'running' &&
        !!r.completion &&
        r.checkId === check.id &&
        r.scope === check.scope &&
        r.definition.revision === check.revision &&
        r.definition.source === check.source &&
        r.runId === current.runId &&
        r.groupId === current.groupId &&
        r.stepId === current.stepId &&
        r.unitId === current.unitId &&
        r.attemptSeq === current.attemptSeq &&
        r.generation === current.generation &&
        r.planRevision === current.planRevision &&
        r.unitRevision === current.unitRevision &&
        r.inputRev === current.inputRev &&
        r.revision === current.revision,
    );
    if (last < 0) continue;
    const other = receiptBasis(receipts, last, threshold, afterSeq);
    if (
      other.class === 'repeated-error' ||
      (result.class === 'progress' && other.class === 'unknown')
    )
      result = other;
  }
  return result;
}
