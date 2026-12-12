import { expect, it } from 'vitest';

import {
  createRun,
  singleUnitScope,
  assertUnitScope,
} from '../../../src/feature/runs/types/index.ts';
import { dispatch } from '../../../src/feature/runs/machine/index.ts';
import { unitScopeSchema } from '../../../src/presentation/ipc/contract/unit/schemas.ts';
import { CONFIG } from './review/helpers.ts';
import { config, finish } from './helpers.ts';

it('generates a wire-compatible admission for a maximum-length implementation step ID', () => {
  const stepId = 'x'.repeat(200);
  const state = createRun({
    id: 'unit00000001',
    repository: '/repo',
    pipeline: 'feature',
    number: 1,
    config: config(
      CONFIG.replace('id: code,', `id: ${stepId},`).replace('goto: code,', `goto: ${stepId},`),
    ),
    baseCommit: 'abc',
    dirtyWarning: false,
    now: 1000,
    split: false,
    groups: [{ title: 'Group', task: 'implement parser' }],
    singleUnit: {
      v: 1,
      stepId,
      unitId: 'parser',
      planRevision: 'p7',
      unitRevision: 'u3',
      inputRev: 'i9',
      budgetMs: 10_000,
    },
  });
  dispatch([state], 1000);
  const group = state.groups[0]!;
  finish(state, 'done', { slug: group.slug });
  dispatch([state], 1100);
  const attempt = group.attempts.at(-1)!;
  expect(attempt.stepId).toBe(stepId);
  const scope = singleUnitScope(state, group, attempt)!;
  expect(scope.admissionId.length).toBeLessThanOrEqual(200);
  expect(unitScopeSchema.parse(scope)).toEqual(scope);
  expect(() => assertUnitScope(state, group, attempt, unitScopeSchema.parse(scope))).not.toThrow();
});

it.each([
  'runId',
  'groupId',
  'stepId',
  'unitId',
  'planRevision',
  'unitRevision',
  'inputRev',
  'admissionId',
] as const)('preserves incoming %s bytes for exact owner comparison', (field) => {
  const scope = {
    runId: 'run',
    groupId: 'group',
    stepId: 'code',
    unitId: 'unit',
    planRevision: 'p',
    unitRevision: 'u',
    inputRev: 'i',
    admissionId: 'admission',
    attemptSeq: 1,
    generation: null,
  };
  for (const value of [` ${scope[field]}`, `${scope[field]} `]) {
    const incoming = { ...scope, [field]: value };
    expect(unitScopeSchema.parse(incoming)).toEqual(incoming);
  }
});
