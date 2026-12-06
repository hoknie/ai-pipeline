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
      if (fault === 'version') raw.v = 2;
      if (fault === 'missing') raw.checks.pop();
      if (fault === 'ambiguous') raw.checks.push({ ...raw.checks[0]!, id: 'another' });
      if (fault === 'duplicate') raw.checks[1]!.id = raw.checks[0]!.id;
      if (fault === 'target') raw.checks[0]!.scope = 'target';
      expect(validate(raw).errors.length).toBeGreaterThan(0);
    },
  );
});
