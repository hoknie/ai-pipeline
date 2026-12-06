import { describe, expect, it } from 'vitest';
import { authorizeCheck } from '../../../../src/feature/runs/services/verification/authorization.ts';
import { observation } from './helpers.ts';

describe('managed command authority', () => {
  it('permits a separate targeted ID only inside the same existing command rights', () => {
    const { state, attempt } = observation();
    const group = state.groups[0]!;
    const specialist = state.run.config.specialists.find((s) => s.slug === attempt.specialist)!;
    specialist.permissions = 'edit';
    specialist.allowCommands = ['npm test'];
    const check = attempt.input.review!.verification!.checks[0]!;
    check.scope = 'target';
    attempt.input.review!.requiredChecks = [];
    expect(authorizeCheck(state, group, attempt, 'gate').scope).toBe('target');
    specialist.allowCommands = [];
    expect(() => authorizeCheck(state, group, attempt, 'gate')).toThrow(/permissions/);
  });
  it.each(['read', 'edit', 'full'] as const)(
    'does not add rights to %s specialist',
    (permission) => {
      const { state, attempt } = observation();
      const group = state.groups[0]!;
      const specialist = state.run.config.specialists.find((s) => s.slug === attempt.specialist)!;
      specialist.permissions = permission;
      specialist.allowCommands = ['npm test'];
      const request = () => authorizeCheck(state, group, attempt, 'gate');
      if (permission === 'read') expect(request).toThrow(/permissions/);
      else expect(request().id).toBe('gate');
    },
  );

  it('requires both approved ID and exact literal command authority', () => {
    const { state, attempt } = observation();
    const group = state.groups[0]!;
    const specialist = state.run.config.specialists.find((s) => s.slug === attempt.specialist)!;
    specialist.permissions = 'edit';
    specialist.allowCommands = ['node --version'];
    expect(() => authorizeCheck(state, group, attempt, 'not-in-snapshot')).toThrow(/catalog/);
    expect(() => authorizeCheck(state, group, attempt, 'gate')).toThrow(/permissions/);
    specialist.allowCommands = ['npm *'];
    const check = attempt.input.review!.verification!.checks[0]!;
    check.argv = ['node', '-e', 'dangerous code'];
    expect(() => authorizeCheck(state, group, attempt, 'gate')).toThrow(/literal argv/);
    check.argv = ['npm', 'test', '--different'];
    expect(() => authorizeCheck(state, group, attempt, 'gate')).toThrow(/literal argv/);
  });
});
