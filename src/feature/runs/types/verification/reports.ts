import type { ImplementationReport } from '../../../agents/types/index.ts';
import type { VerificationPolicyV1 } from '../../../swarm-config/types/index.ts';
import type { VerificationFingerprint } from './fingerprint.ts';
import { verificationReceiptFreshness } from './freshness.ts';
import type { VerificationReceiptV1 } from './receipt.ts';
import { sameVerificationScope } from './receipt.ts';

export type VerificationReportScope = Pick<
  VerificationReceiptV1,
  | 'runId'
  | 'groupId'
  | 'stepId'
  | 'unitId'
  | 'attemptSeq'
  | 'generation'
  | 'revision'
  | 'inputRev'
  | 'planRevision'
  | 'unitRevision'
>;

/** Ephemeral daemon facts collected for THIS use, not a persisted validation decision. */
export interface VerificationReportContext {
  policy: VerificationPolicyV1;
  scope: VerificationReportScope;
  receipts: readonly VerificationReceiptV1[];
  current: Readonly<Record<string, VerificationFingerprint>>;
  /** IDs whose protected logs were freshly checked for completeness and integrity. */
  intactLogRefs: readonly string[];
}

export interface ResolvedVerificationReport {
  problem: string | null;
  checks: { command: string; result: 'passed' | 'failed'; evidence: string }[];
}

/** References remain the authority; the returned legacy shape is a one-way reader projection. */
export function resolveVerificationReport(
  implementation: ImplementationReport,
  requiredChecks: readonly string[],
  context: VerificationReportContext,
  scope: 'target' | 'final' = 'final',
  requiredIds?: readonly string[],
): ResolvedVerificationReport {
  const fail = (problem: string): ResolvedVerificationReport => ({ problem, checks: [] });
  if (context.policy.v !== 1) return fail('unsupported verification policy version');
  const resolved: ResolvedVerificationReport['checks'] = [];
  const seen = new Set<string>();
  const checkIds = new Set<string>();
  for (const check of implementation.checks) {
    if (!check.receiptId)
      return fail('verification requires receipt references, not claimed results');
    if (seen.has(check.receiptId)) return fail('duplicate receipt ID');
    seen.add(check.receiptId);
    const receipts = context.receipts.filter((receipt) => receipt.id === check.receiptId);
    if (receipts.length !== 1) return fail('unknown or ambiguous verification receipt');
    const receipt = receipts[0]!;
    if (receipt.v !== 1) return fail('unsupported verification receipt version');
    if (receipt.provenance.channel !== 'daemon')
      return fail('untrusted verification receipt provenance');
    if (!sameVerificationScope(receipt, { ...context.scope, scope: receipt.scope }))
      return fail('foreign or stale verification receipt scope');
    if (receipt.scope !== scope)
      return fail(`required verification receipt must have ${scope} scope`);
    if (
      context.receipts.some(
        (other) =>
          other.id !== receipt.id &&
          other.checkId === receipt.checkId &&
          sameVerificationScope(other, receipt) &&
          (other.managed?.rerun?.previousId === receipt.id ||
            (receipt.managed !== undefined &&
              other.managed?.key === receipt.managed.key &&
              other.managed.ordinal > receipt.managed.ordinal)),
      )
    )
      return fail('verification receipt has been superseded by a rerun');
    const definitions = context.policy.checks.filter((item) => item.id === receipt.checkId);
    if (definitions.length !== 1) return fail('unknown or ambiguous verification check ID');
    const definition = definitions[0]!;
    if (checkIds.has(receipt.checkId)) return fail('duplicate verification check ID');
    checkIds.add(receipt.checkId);
    if (
      definition.scope !== scope ||
      receipt.definition.source !== definition.source ||
      receipt.definition.revision !== definition.revision ||
      JSON.stringify(receipt.argv) !== JSON.stringify(definition.argv) ||
      receipt.cwd !== definition.cwd
    )
      return fail('verification check definition does not match frozen catalog');
    if (receipt.status !== 'passed') return fail('verification receipt has not passed');
    const freshness = verificationReceiptFreshness(
      receipt,
      context.current[receipt.id],
      context.intactLogRefs,
    );
    if (freshness.status !== 'fresh')
      return fail(`verification receipt is ${freshness.status}: ${freshness.reasons.join(', ')}`);
    resolved.push({
      command: definition.command,
      result: 'passed',
      evidence: `Verification receipt ${receipt.id}; log ${receipt.logRef}`,
    });
  }
  for (const command of requiredChecks) {
    const definitions = context.policy.checks.filter(
      (item) => item.command === command && item.scope === 'final',
    );
    if (definitions.length !== 1)
      return fail(`required check has no unique catalog ID: ${command}`);
    if (!checkIds.has(definitions[0]!.id)) return fail(`required check has no receipt: ${command}`);
  }
  for (const id of requiredIds ?? [])
    if (!checkIds.has(id)) return fail(`required check has no receipt: ${id}`);
  return { problem: null, checks: resolved };
}
