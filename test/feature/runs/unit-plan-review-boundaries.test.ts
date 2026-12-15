import { describe, expect, it } from 'vitest';
import { dispatch, transition } from '../../../src/feature/runs/machine/index.ts';
import {
  openFindings,
  stagnantRounds,
  type Report,
  type RunState,
} from '../../../src/feature/runs/types/index.ts';
import { finishFinal } from '../../../src/feature/runs/machine/unit-plan/revision.ts';
import { finalBudgetSpent } from '../../../src/feature/runs/machine/unit-plan/final-budget.ts';
import { openStorage, temporaryStorage } from '../storage.ts';
import { finding } from './review/helpers.ts';
import {
  atFinal,
  completeCurrent,
  context,
  input,
  revision,
  verification,
} from './unit-plan.helpers.ts';

const strategy = {
  summary: 'Repair the existing finding with a revised approach',
  slices: [{ title: 'Preserve data', acceptance: 'Regression test preserves every field' }],
};

function complete(state: RunState, report: Report, sessionId: string | null = null) {
  const group = state.groups[0]!;
  const attempt = group.attempts.at(-1)!;
  if (sessionId)
    transition(
      state,
      { kind: 'attempt_session', group: group.slug, seq: attempt.seq, sessionId },
      2799,
    );
  transition(state, { kind: 'report', group: group.slug, seq: attempt.seq, report }, 2800);
  const effects = transition(
    state,
    {
      kind: 'attempt_exited',
      group: group.slug,
      seq: attempt.seq,
      exit: { sessionId, usage: null, failure: null, outsideChanges: [] },
    },
    2801,
  );
  for (const effect of effects)
    if (effect.kind === 'commit')
      transition(state, { kind: 'commit_succeeded', group: group.slug, seq: attempt.seq }, 2802);
}

function review(state: RunState, reject = true) {
  const group = state.groups[0]!;
  finishFinal(
    context(state, verification(state)),
    group.slug,
    group.attempts.at(-1)!.seq,
    ['fresh-receipt'],
    100,
  );
  dispatch([state], 2700);
  complete(state, {
    verdict: reject ? 'rejected' : 'done',
    summary: 'Review the completed revision',
    feedback: null,
    review: { findings: reject ? [finding('F1')] : [], resolved: [] },
  });
}

function replacement(state: RunState, id: string) {
  const group = state.groups[0]!;
  const plan = revision(state);
  plan.revision = id;
  plan.parentRevision = group.unitPlan!.revision.revision;
  plan.units[0]!.findingRefs = ['F1'];
  plan.units.forEach((unit) => {
    unit.unitRevision += `-${id}`;
  });
  return plan;
}

describe('unit-plan review routing boundaries', () => {
  it.each([
    { limit: 'maxRounds', rounds: 2, stagnant: 2 },
    { limit: 'stagnantRounds=1', rounds: 2, stagnant: 1 },
    { limit: 'stagnantRounds=2', rounds: 3, stagnant: 2 },
  ])(
    'preserves the $limit stop and resumes its plan author once after human authorization and restart',
    ({ limit, rounds, stagnant }) => {
      const request = input();
      const reject = request.config.pipelines[0]!.steps[2]!.onReject!;
      if (limit === 'maxRounds') reject.maxRounds = 1;
      else reject.review!.stagnantRounds = stagnant;
      const f = atFinal(request);
      review(f.state);
      for (let round = 1; round < rounds; round++) {
        expect(dispatch([f.state], 2900).filter((e) => e.kind === 'start_attempt')).toHaveLength(1);
        expect(f.group.attempts.at(-1)!.input.review?.role).toBe('recovery');
        complete(f.state, {
          verdict: 'done',
          summary: 'Revised plan',
          feedback: null,
          strategy,
          plan: replacement(f.state, `p${round + 1}`),
        });
        for (let index = 0; index < 3; index++) {
          dispatch([f.state], 3000 + index);
          completeCurrent(f.state);
        }
        review(f.state);
      }
      expect(f.group).toMatchObject({ status: 'needs_human', humanOnly: 'review_cycle' });
      expect(f.group.question).toContain(
        limit === 'maxRounds' ? 'limit exhausted' : 'after strategy recovery',
      );
      expect(f.group.pending).toMatchObject({ stepIndex: 0, recoveryFor: 'review' });
      expect(f.group.unitPlan!.cursor).toBe(3);
      if (stagnant === 2 && limit !== 'maxRounds') {
        expect(stagnantRounds(f.group, 'review')).toBe(2);
        const legacy = structuredClone(f.group);
        delete legacy.unitPlan;
        expect(stagnantRounds(legacy, 'review')).toBe(1);
        const strategyOnly = structuredClone(f.group);
        for (const attempt of strategyOnly.attempts) if (attempt.report) delete attempt.report.plan;
        expect(stagnantRounds(strategyOnly, 'review')).toBe(1);
      }
      expect(f.group.attempts.filter((a) => a.input.review?.role === 'recovery')).toHaveLength(
        rounds - 1,
      );
      expect(dispatch([f.state], 3100)).toEqual([]);
      const budget = {
        spent: f.group.singleUnit!.spentMs,
        final: finalBudgetSpent(f.group.unitPlan),
      };
      const history = structuredClone(f.group.unitPlan!.history);
      let store = temporaryStorage();
      const path = String(store.database.prepare('PRAGMA database_list').get()!.file);
      try {
        store.runs.saveRun(f.state);
        store.database.close();
        store = openStorage(path);
        const loaded = store.runs.loadRun(f.state.run.id)!;
        const group = loaded.groups[0]!;
        expect(dispatch([loaded], 3200)).toEqual([]);
        expect(() =>
          transition(
            loaded,
            { kind: 'answer', group: group.slug, answer: 'continue', by: 'observer' },
            3300,
          ),
        ).toThrow(/only for a person/);
        transition(
          loaded,
          {
            kind: 'answer',
            group: group.slug,
            answer: 'Authorize one more revised approach',
            by: 'human',
          },
          3301,
        );
        store.runs.saveRun(loaded);
        store.database.close();
        store = openStorage(path);
        const resumed = store.runs.loadRun(f.state.run.id)!;
        const restored = resumed.groups[0]!;
        const effects = dispatch([resumed], 3400);
        expect(effects.filter((e) => e.kind === 'start_attempt')).toHaveLength(1);
        expect(dispatch([resumed], 3401)).toEqual([]);
        const attempt = restored.attempts.at(-1)!;
        expect(attempt).toMatchObject({
          stepId: 'plan',
          input: {
            review: {
              role: 'recovery',
              reviewerStep: 'review',
              findings: [finding('F1')],
            },
          },
        });
        expect(attempt.input.decisions.at(-1)?.answer).toBe('Authorize one more revised approach');
        expect(restored.rejections.review).toBe(rounds);
        expect(openFindings(restored, 'review')).toEqual([finding('F1')]);
        expect(restored.singleUnit!.spentMs).toBe(budget.spent);
        expect(finalBudgetSpent(restored.unitPlan)).toBe(budget.final);
        expect(restored.unitPlan!.history).toEqual(history);
        const previousWriter = restored.attempts.findLast((item) => item.stepId === 'code')!;
        expect(previousWriter.sessionId).toBe(`session-${previousWriter.seq}`);
        const previousAdmission = previousWriter.input.singleUnit!.admissionId;
        complete(resumed, {
          verdict: 'done',
          summary: 'Human-authorized replacement',
          feedback: null,
          strategy,
          plan: replacement(resumed, `p${rounds + 1}`),
        });
        expect(restored.unitPlan!.revision.revision).toBe(`p${rounds + 1}`);
        expect(restored.unitPlan!.finalSpentMs).toBe(budget.final);
        expect(dispatch([resumed], 3500).filter((e) => e.kind === 'start_attempt')).toHaveLength(1);
        expect(restored.attempts.at(-1)).toMatchObject({
          stepId: 'code',
          resumeSession: null,
          generation: restored.attempts.at(-1)!.seq,
          input: {
            review: { findings: [finding('F1')] },
            singleUnit: { unitId: 'first', planRevision: `p${rounds + 1}` },
          },
        });
        expect(restored.attempts.at(-1)!.generation).not.toBe(previousWriter.generation);
        expect(restored.attempts.at(-1)!.input.singleUnit!.admissionId).not.toBe(previousAdmission);
      } finally {
        store.database.close();
      }
    },
  );

  it('isolates strategy-only recovery of another managed review cycle from the executable plan', () => {
    const request = input();
    const steps = request.config.pipelines[0]!.steps;
    const otherCode = { ...structuredClone(steps[1]!), id: 'other-code' };
    const otherReview = structuredClone(steps[2]!);
    otherReview.id = 'other-review';
    otherReview.onReject!.goto = 'other-code';
    otherReview.onReject!.review!.stagnantRounds = 1;
    otherReview.onReject!.review!.requiredChecks = [];
    delete otherReview.onReject!.review!.verification;
    delete otherReview.onReject!.review!.escalationSpecialist;
    steps.splice(3, 0, otherCode, otherReview);
    const f = atFinal(request);
    review(f.state, false);
    const plan = structuredClone(f.group.unitPlan);
    const budget = f.group.singleUnit!.spentMs;
    for (let round = 0; round < 2; round++) {
      dispatch([f.state], 2900);
      expect(f.group.attempts.at(-1)!.stepId).toBe('other-code');
      complete(
        f.state,
        {
          verdict: 'done',
          summary: 'Other implementation',
          feedback: null,
          implementation: {
            files: ['other.ts'],
            resolutions: round
              ? [{ id: 'OTHER', change: 'Repair other cycle', tests: 'Other regression passes' }]
              : [],
            checks: [],
          },
        },
        'other-session',
      );
      dispatch([f.state], 2901);
      expect(f.group.attempts.at(-1)!.stepId).toBe('other-review');
      complete(f.state, {
        verdict: 'rejected',
        summary: 'Other review',
        feedback: null,
        review: { findings: [finding('OTHER')], resolved: [] },
      });
    }
    const previousWriter = f.group.attempts.findLast((item) => item.stepId === 'other-code')!;
    expect(previousWriter.sessionId).toBe('other-session');
    expect(previousWriter.generation).not.toBeNull();
    const admissions = structuredClone(f.group.singleUnit!.admissions);
    dispatch([f.state], 2902);
    const attempt = f.group.attempts.at(-1)!;
    expect(attempt.input.review).toMatchObject({ role: 'recovery', reviewerStep: 'other-review' });
    const report = {
      verdict: 'done' as const,
      summary: 'Other strategy',
      feedback: null,
      strategy,
    };
    const event = {
      kind: 'report' as const,
      group: f.group.slug,
      seq: attempt.seq,
      report: { ...report, plan: replacement(f.state, 'foreign-plan') },
    };
    expect(() => transition(f.state, event, 3000)).toThrow(/not the planner or strategy recovery/);
    expect(attempt.report).toBeNull();
    expect(f.group.unitPlan).toEqual(plan);
    complete(f.state, report);
    expect(f.group.unitPlan).toEqual(plan);
    expect(f.group.singleUnit!.spentMs).toBe(budget);
    expect(f.group.pending?.managedResume).toBe(true);
    expect(dispatch([f.state], 3100).filter((e) => e.kind === 'start_attempt')).toHaveLength(1);
    expect(f.group.attempts.at(-1)).toMatchObject({
      stepId: 'other-code',
      specialist: previousWriter.specialist,
      runtime: previousWriter.runtime,
      model: previousWriter.model,
      resumeSession: 'other-session',
      generation: previousWriter.generation,
      input: {
        review: { reviewerStep: 'other-review', findings: [finding('OTHER')] },
      },
    });
    expect(f.group.attempts.at(-1)!.input.singleUnit).toBeUndefined();
    expect(f.group.singleUnit!.admissions).toEqual(admissions);
  });
});
