import { describe, expect, it } from 'vitest';
import { reviewAssignment } from '../../../../src/feature/runs/types/review/history.ts';
import { transition } from '../../../../src/feature/runs/machine/index.ts';
import { config, group, run } from '../helpers.ts';
import { CONFIG } from './helpers.ts';

const verification = (revision: string) =>
  `verification: { v: 1, revision: ${revision}, checks: [{ id: gate, command: npm run check, scope: final, source: approved, revision: v1, argv: [npm, run, check], cwd: /worktree }] }`;
const opted = (revision = 'catalog-v1') =>
  CONFIG.replace(
    'required_checks: [npm run check]',
    `required_checks: [npm run check], ${verification(revision)}`,
  );
const assignment = (state: ReturnType<typeof run>) =>
  reviewAssignment(state.run, group(state), { ...group(state).pending!, stepIndex: 1 });

describe('creation-only verification policy', () => {
  it('copies the frozen catalog and required checks into each assignment, without aliasing', () => {
    const state = run(1, { configText: opted() });
    const first = assignment(state)!;
    expect(first.verification?.revision).toBe('catalog-v1');
    expect(first.requiredChecks).toEqual(['npm run check']);
    first.verification!.checks[0]!.revision = 'worker-mutation';
    first.requiredChecks.push('unapproved');
    expect(assignment(state)!.verification!.checks[0]!.revision).toBe('v1');
    expect(assignment(state)!.requiredChecks).toEqual(['npm run check']);
  });
  it.each([undefined, null])(
    'never opts a legacy snapshot with %s metadata into refreshed config',
    (legacy) => {
      const state = run(1, { configText: CONFIG });
      state.run.verificationPolicy = legacy;
      state.run.config = config(opted());
      expect(assignment(state)?.verification).toBeUndefined();
      expect(state.run.verificationPolicy).toBe(legacy);
    },
  );
  it('preserves an opted-in snapshot across config replacement, serialization and variant changes', () => {
    const state = run(1, { configText: opted() });
    const before = structuredClone(state.run.verificationPolicy);
    state.run.config = config(
      opted('catalog-v2').replace('required_checks: [npm run check]', 'required_checks: []'),
    );
    transition(
      state,
      { kind: 'variant_set', variant: 'another', config: config(opted('catalog-v3')) },
      2000,
    );
    expect(state.run.verificationPolicy).toEqual(before);
    const reopened = JSON.parse(JSON.stringify(state)) as typeof state;
    expect(assignment(reopened)?.verification?.revision).toBe('catalog-v1');
    expect(assignment(reopened)?.requiredChecks).toEqual(['npm run check']);
  });
  it('preserves legacy policy absence across variant changes', () => {
    const state = run(1, { configText: CONFIG });
    const before = state.run.verificationPolicy;
    transition(state, { kind: 'variant_set', variant: 'another', config: config(opted()) }, 2000);
    expect(state.run.verificationPolicy).toBe(before);
    expect(assignment(state)?.verification).toBeUndefined();
  });
});
