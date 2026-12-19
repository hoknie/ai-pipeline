import {
  REPAIR_AXES,
  type ImplementationReport,
  type ReviewFinding,
  type ReviewReport,
} from '../../../agents/types/index.ts';

const normalized = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/** Group only assigned resolutions, never unrelated units or unaddressed suggestions. */
export function checkFamilies(findings: ReviewFinding[], report: ImplementationReport) {
  const families = new Map<string, string[]>();
  for (const f of findings) {
    if (!report.resolutions.some((r) => r.id === f.id)) continue;
    const key = f.cause === undefined ? 'id:' + f.id : 'cause:' + f.cause;
    const ids = families.get(key) ?? [];
    ids.push(f.id);
    families.set(key, ids);
  }
  for (const ids of families.values()) {
    const owners = report.resolutions.filter((r) => ids.includes(r.id) && r.proof?.matrix);
    if (owners.length !== 1)
      return (
        'Supply exactly one proof.matrix per cause for ' +
        ids.join(', ') +
        ': original, control, variant, transition, recovery'
      );
    const owner = owners[0]!;
    const proof = owner.proof!;
    const matrix = proof.matrix!;
    const label = 'proof.matrix for ' + owner.id;
    if (new Set(REPAIR_AXES.map((k) => normalized(matrix[k].test))).size !== REPAIR_AXES.length)
      return label + ' requires distinct test cases including inputs for parameterized tests';
    if (normalized(matrix.original.before) === normalized(matrix.original.after))
      return label + ' must show the original failure and changed outcome';
    for (const axis of REPAIR_AXES) {
      const ref = matrix[axis].check ?? proof.check;
      if (
        ref !== undefined &&
        !report.checks.some(
          (c) => c.receiptId === ref || (c.result === 'passed' && c.command === ref),
        )
      )
        return label + '.' + axis + ' needs a passed command or receipt in this implementation';
    }
  }
  return null;
}

export function checkFamilyAudit(
  implementation: ImplementationReport | undefined,
  review: ReviewReport,
) {
  const owners = implementation?.resolutions.filter((r) => r.proof?.matrix).map((r) => r.id) ?? [];
  const checks = review.familyChecks ?? [];
  if (checks.length !== owners.length || owners.some((id) => !checks.some((c) => c.id === id)))
    return (
      'review.familyChecks must independently verify each proof.matrix owner exactly once: ' +
      owners.join(', ')
    );
  return null;
}
