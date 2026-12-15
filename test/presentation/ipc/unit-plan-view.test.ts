import { describe, expect, it } from 'vitest';

import { createRun } from '../../../src/feature/runs/types/index.ts';
import {
  SPLIT_GROUP,
  MESSAGE_GROUP,
  RESOLVE_GROUP,
  REPAIR_GROUP,
} from '../../../src/feature/runs/types/constants.ts';
import { groupView } from '../../../src/presentation/ipc/views/groups.ts';
import { groupUnitPlanView } from '../../../src/presentation/ipc/views/unit-plan/groups.ts';
import { input, revision } from '../../feature/runs/unit-plan.helpers.ts';

function fixture() {
  const state = createRun(input());
  const group = state.groups[0]!;
  const plan = revision(state);
  group.unitPlan = {
    revision: plan,
    cursor: 1,
    units: plan.units.map((unit, index) => ({
      unitId: unit.id,
      criteria: [...unit.criteria],
      status: index === 0 ? 'accepted' : index === 1 ? 'checking' : 'blocked',
      ...(index === 2 ? { reason: 'Required target check failed' } : {}),
    })),
    history: [],
    assignments: [],
  };
  return { state, group };
}

describe('sequential plan group projection', () => {
  it('shows waiting only with the explicit creation-time policy and no group plan', () => {
    const state = createRun(input());
    const group = state.groups[0]!;
    expect(groupUnitPlanView(state, group)).toEqual({
      stepId: 'code',
      state: 'waiting',
      cursor: 0,
      units: [],
    });
    state.run.unitPlan = null;
    expect(groupUnitPlanView(state, group)).toBeUndefined();
    delete state.run.unitPlan;
    expect(groupUnitPlanView(state, group)).toBeUndefined();
  });

  it.each([SPLIT_GROUP, MESSAGE_GROUP, RESOLVE_GROUP, REPAIR_GROUP])(
    'does not invent a plan for service group %s',
    (slug) => {
      const { state, group } = fixture();
      expect(groupUnitPlanView(state, { ...group, slug })).toBeUndefined();
    },
  );

  it('projects goal, saved criteria, three statuses and the unit blocked reason', () => {
    const { state, group } = fixture();
    expect(groupUnitPlanView(state, group)).toEqual({
      stepId: 'code',
      state: 'ready',
      revision: 'p1',
      cursor: 1,
      units: [
        {
          unitId: 'first',
          goal: 'Implement first',
          criteria: ['first passes'],
          status: 'accepted',
        },
        {
          unitId: 'second',
          goal: 'Implement second',
          criteria: ['second passes'],
          status: 'checking',
        },
        {
          unitId: 'third',
          goal: 'Implement third',
          criteria: ['third passes'],
          status: 'blocked',
          reason: 'Required target check failed',
        },
      ],
    });
  });

  it('clones nested display arrays and never exposes internal assignments or history', () => {
    const { state, group } = fixture();
    const view = groupUnitPlanView(state, group)!;
    view.units[0]!.criteria.push('client mutation');
    view.units[1]!.status = 'active';
    expect(group.unitPlan!.units[0]!.criteria).toEqual(['first passes']);
    expect(group.unitPlan!.units[1]!.status).toBe('checking');
    expect(view).not.toHaveProperty('assignments');
    expect(view).not.toHaveProperty('history');
    expect(view.units[0]).not.toHaveProperty('handoff');
  });

  it('integrates with groupView and obeys the existing unit visibility boundary', () => {
    const { state, group } = fixture();
    expect(groupView(state, group, '/worktree', null, 2000).unitPlan?.state).toBe('ready');
    expect(
      groupView(state, group, '/worktree', null, 2000, null, undefined, false).unitPlan,
    ).toBeUndefined();
  });
});
