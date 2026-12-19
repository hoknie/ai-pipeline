import { expect, it } from 'vitest';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { operatorControls } from '../../../src/feature/runs/services/index.ts';
import { freshPending } from '../../../src/feature/runs/types/index.ts';
import { atReview, finding, review } from './review/helpers.ts';

it('compares strategy with the accepted plan before staging planner feedback', () => {
  const state = atReview();
  review(state, [finding()]);
  const group = state.groups[0]!;
  group.status = 'failed';
  group.pending = freshPending(1);
  state.run.unitPlan = { v: 1, stepId: 'code' };
  const controls = () => operatorControls(state, group.slug, 'code', 3_000);
  expect(controls().actions).not.toContain('strategy');
  group.unitPlan = {
    revision: {
      v: 1,
      revision: 'accepted-plan',
      parentRevision: null,
      sourceRef: 'fixture',
      finalCheckIds: [],
      units: [
        {
          id: 'unit',
          unitRevision: 'rev-1',
          goal: 'Preserve values',
          scope: [],
          criteria: [],
          requirementRefs: [],
          findingRefs: [],
          dependsOn: [],
          checkIds: [],
        },
      ],
    },
    cursor: 0,
    units: [{ unitId: 'unit', status: 'active', criteria: [] }],
    assignments: [],
    history: [],
  };
  expect(controls().actions).toContain('strategy');
  state.run.provider = 'not-in-planner-chain';
  expect(controls().actions).not.toContain('strategy');
  state.run.provider = null;
  const command = {
    kind: 'operator_strategy',
    group: group.slug,
    step: 'code',
    parentRevision: 'wrong',
    reason: 'Keep the invariant but change the implementation approach',
  } as const;
  const before = structuredClone(state);
  expect(() =>
    transition(
      state,
      { ...command, parentRevision: 'accepted-plan' },
      3000,
      undefined,
      new Set(Object.keys(state.run.config.runtimes)),
    ),
  ).toThrow(/not available/);
  expect(state).toEqual(before);
  expect(() => transition(state, command, 3_000)).toThrow(/parent revision is stale/);
  expect(state).toEqual(before);
  transition(state, { ...command, parentRevision: 'accepted-plan' }, 3_000);
  expect(group.status).toBe('queued');
  expect(group.pending).toMatchObject({ stepIndex: 0, recoveryFor: 'review' });
  expect(group.pending?.feedback).toContain(command.reason);
  expect(group.pending?.feedback).toContain('R1');
  expect(group.unitPlan.revision.revision).toBe('accepted-plan');
});
