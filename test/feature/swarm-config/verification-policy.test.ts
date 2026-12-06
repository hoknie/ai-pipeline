import { describe, expect, it } from 'vitest';
import { checkReviewPolicy } from '../../../src/feature/swarm-config/services/sections/review/validate.ts';
import type { ValidateContext } from '../../../src/feature/swarm-config/services/validate-context.ts';

const catalog = () => ({
  v: 1,
  revision: 'catalog-v1',
  checks: ['test', 'lint'].map((id) => ({
    id,
    command: `npm ${id}`,
    scope: 'final',
    source: 'approved',
    revision: 'v1',
    argv: ['npm', id],
    cwd: '/worktree',
  })),
});
const validate = (verification?: unknown) => {
  const ctx: ValidateContext = { errors: [] };
  const policy = checkReviewPolicy(
    ctx,
    {
      required_checks: ['npm test', 'npm lint'],
      ...(verification === undefined ? {} : { verification }),
    },
    'review',
  );
  return { errors: ctx.errors, policy };
};

describe('verification snapshot opt-in', () => {
  it('accepts the maximum valid catalog with all 50 checks required', () => {
    const raw = catalog();
    raw.checks = Array.from({ length: 50 }, (_, i) => ({
      ...raw.checks[0]!,
      id: `check-${i}`,
      command: `npm run check-${i}`,
      argv: ['npm', 'run', `check-${i}`],
    }));
    const ctx: ValidateContext = { errors: [] };
    const policy = checkReviewPolicy(
      ctx,
      {
        required_checks: raw.checks.map((check) => check.command),
        verification: raw,
      },
      'review',
    );
    expect(ctx.errors).toEqual([]);
    expect(policy?.verification?.checks).toHaveLength(50);
    expect(policy?.requiredChecks).toHaveLength(50);
  });
  it.each([' gate', 'gate ', ' gate ', '\tgate\n'])(
    'rejects unreachable whitespace-bearing check ID %j with its exact field path',
    (id) => {
      const raw = catalog();
      raw.checks[0]!.id = id;
      expect(validate(raw).errors).toContainEqual({
        path: 'review.verification.checks[0].id',
        message: 'must not have leading or trailing whitespace',
      });
    },
  );
  it('allows separate targeted IDs without making them substitutes for required final checks', () => {
    const raw = catalog();
    raw.checks.push({
      ...raw.checks[0]!,
      id: 'targeted',
      command: 'npm run unit',
      argv: ['npm', 'run', 'unit'],
      scope: 'target',
    });
    expect(validate(raw).errors).toEqual([]);
    expect(validate(raw).policy?.verification?.checks.at(-1)?.scope).toBe('target');
    raw.checks[0]!.scope = 'target';
    expect(validate(raw).errors.some((error) => error.message.includes('final check ID'))).toBe(
      true,
    );
  });
  it('leaves missing policy legacy and accepts a versioned unambiguous catalog', () => {
    expect(validate().policy?.verification).toBeUndefined();
    const raw = catalog();
    expect(validate(raw).errors).toEqual([]);
    expect(validate(raw).policy?.verification).toEqual(raw);
  });
  it.each(['version', 'missing', 'ambiguous', 'duplicate', 'target'] as const)(
    'rejects %s catalog',
    (fault) => {
      const raw = catalog();
      expect(validate(raw).errors).toEqual([]);
      if (fault === 'version') raw.v = 2;
      if (fault === 'missing') raw.checks.pop();
      if (fault === 'ambiguous') raw.checks.push({ ...raw.checks[0]!, id: 'another' });
      if (fault === 'duplicate') raw.checks[1]!.id = raw.checks[0]!.id;
      if (fault === 'target') raw.checks[0]!.scope = 'target';
      const expected = {
        version: {
          path: 'review.verification.v',
          message: 'unsupported verification policy version; expected 1',
        },
        missing: {
          path: 'review.verification.checks',
          message: 'required check must map to exactly one final check ID: npm lint',
        },
        ambiguous: {
          path: 'review.verification.checks[2].command',
          message: 'ambiguous required check mapping',
        },
        duplicate: { path: 'review.verification.checks[1].id', message: 'duplicate check ID' },
        target: {
          path: 'review.verification.checks',
          message: 'required check must map to exactly one final check ID: npm test',
        },
      };
      expect(validate(raw).errors).toContainEqual(expected[fault]);
    },
  );
});
