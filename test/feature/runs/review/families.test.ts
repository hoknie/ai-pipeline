import { expect, it } from 'vitest';
import {
  checkFamilies,
  checkFamilyAudit,
} from '../../../../src/feature/runs/types/review/families.ts';
import {
  validateReviewData,
  type ImplementationReport,
} from '../../../../src/feature/agents/types/index.ts';
import { implementationReportSchema } from '../../../../src/presentation/ipc/contract/review/schemas.ts';
import { finding } from './helpers.ts';
import { reproduction } from './audit-fixtures.ts';

const findings = [
  finding('A', { cause: 'rename' }),
  finding('B', { cause: 'rename', severity: 'minor' }),
];
function implementation(): ImplementationReport {
  const proof = { check: 'test', before: 'null lost', neighbor: 'delete works' };
  return {
    files: ['form.ts'],
    checks: [{ command: 'test', result: 'passed', evidence: 'run' }],
    resolutions: [
      {
        id: 'A',
        change: 'fix',
        tests: 'rename',
        proof: { ...proof, matrix: structuredClone(reproduction) },
      },
      { id: 'B', change: 'fix', tests: 'delete', proof },
    ],
  };
}
it('shares a matrix by cause within one scope and separates distinct causes', () => {
  const impl = implementation();
  expect(checkFamilies(findings, impl)).toBeNull();
  expect(checkFamilies([findings[0]!, finding('B')], impl)).toMatch(/matrix/);
  impl.resolutions[1]!.proof!.matrix = reproduction;
  expect(checkFamilies(findings, impl)).toMatch(/exactly one/);
  expect(checkFamilies([finding('A'), finding('B')], impl)).toBeNull();
});
it('rejects missing rows at both boundaries and duplicate test cases or unchanged original observations', () => {
  const impl = implementation();
  const matrix = impl.resolutions[0]!.proof!.matrix!;
  matrix.variant.test = ' RENAME   NULL ';
  expect(checkFamilies(findings, impl)).toMatch(/distinct/);
  matrix.variant.test = 'nested';
  matrix.original.after = matrix.original.before;
  expect(checkFamilies(findings, impl)).toMatch(/original failure/);
  Reflect.deleteProperty(matrix, 'recovery');
  expect(implementationReportSchema.safeParse(impl).success).toBe(false);
  expect(validateReviewData({ implementation: impl })).toMatch(/matrix/);
});
it('checks row-specific references and requires an independent observation for the exact owner', () => {
  const impl = implementation();
  impl.resolutions[0]!.proof!.matrix!.transition.check = 'r1';
  impl.checks.push({ command: 'r1', result: 'failed', evidence: 'failed' });
  expect(checkFamilies(findings, impl)).toMatch(/transition/);
  impl.checks[1] = { receiptId: 'r1' };
  expect(checkFamilies(findings, impl)).toBeNull();
  const review = { findings: [], resolved: [], familyChecks: [{ id: 'B', evidence: 'wrong' }] };
  expect(checkFamilyAudit(impl, review)).toMatch(/familyChecks/);
  review.familyChecks = [{ id: 'A', evidence: 'good' }];
  expect(checkFamilyAudit(impl, review)).toBeNull();
  review.familyChecks.push(...review.familyChecks);
  expect(validateReviewData({ review })).toMatch(/familyChecks/);
});
