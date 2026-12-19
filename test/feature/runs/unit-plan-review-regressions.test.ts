import { describe, expect, it } from 'vitest';
import { dispatch, transition } from '../../../src/feature/runs/machine/index.ts';
import { createRun } from '../../../src/feature/runs/types/index.ts';
import { finishFinal } from '../../../src/feature/runs/machine/unit-plan/revision.ts';
import { managedStep } from '../../../src/feature/runs/services/verification/operator/step.ts';
import {
  atFinal,
  completeCurrent,
  context,
  input,
  revision,
  started,
  verification,
} from './unit-plan.helpers.ts';
import { finding } from './review/helpers.ts';
import { temporaryStorage } from '../storage.ts';

function rejectedReview() {
  const f = atFinal();
  finishFinal(
    context(f.state, verification(f.state)),
    f.group.slug,
    f.attempt.seq,
    ['fresh-receipt'],
    100,
  );
  dispatch([f.state], 2700);
  const review = f.group.attempts.at(-1)!;
  const live = () => managedStep(f.state, f.group, 'code', f.attempt.seq, 2800)!;
  const historical = () => managedStep(f.state, f.group, 'code', f.attempt.seq, 2800, true)!;
  const before = live();
  const history = historical();
  expect(before).toMatchObject({ phase: 'complete', finalGate: 'passed', planRevision: 'p1' });
  const report = {
    verdict: 'rejected' as const,
    summary: 'Two addressed findings',
    feedback: null,
    review: { findings: [finding('F_A'), finding('F_B')], resolved: [] },
  };
  transition(f.state, { kind: 'report', group: f.group.slug, seq: review.seq, report }, 2800);
  transition(
    f.state,
    {
      kind: 'attempt_exited',
      group: f.group.slug,
      seq: review.seq,
      exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
    },
    2801,
  );
  expect(live().phase).toBe('complete');
  transition(f.state, { kind: 'commit_succeeded', group: f.group.slug, seq: review.seq }, 2802);
  expect(live()).toMatchObject({
    phase: 'active',
    finalGate: 'passed',
    planRevision: 'p1',
    units: before.units,
  });
  expect(historical()).toEqual(history);
  dispatch([f.state], 2900);
  expect(live()).toMatchObject({
    phase: 'active',
    finalGate: 'passed',
    planRevision: 'p1',
    units: before.units,
  });
  return { ...f, recovery: f.group.attempts.at(-1)! };
}

it.each([false, true])(
  'P9-49: final gate owns wall end unless human review=%s holds it open',
  (humanReview) => {
    const f = atFinal();
    f.state.run.config.pipelines[0]!.steps.find((x) => x.id === 'code')!.humanReview = humanReview;
    const first = f.group.attempts.find((attempt) => attempt.stepId === 'code')!;
    const finalAt = 3000;
    const approveAt = 63_000;
    transition(
      f.state,
      {
        kind: 'unit_final_finished',
        group: f.group.slug,
        seq: f.attempt.seq,
        receiptIds: ['fresh-receipt'],
        elapsedMs: 100,
      },
      finalAt,
      verification(f.state),
    );
    const view = (now: number) => managedStep(f.state, f.group, 'code', null, now)!;
    if (humanReview) {
      expect(view(approveAt)).toMatchObject({
        phase: 'active',
        time: { wallMs: approveAt - first.startedAt },
      });
      transition(f.state, { kind: 'answer', group: f.group.slug, answer: 'approve' }, approveAt);
    }
    expect(view(approveAt + 60_000)).toMatchObject({
      phase: 'complete',
      time: { wallMs: (humanReview ? approveAt : finalAt) - first.startedAt },
    });
  },
);

describe('unit-plan review and deferred authorization regressions', () => {
  it('keeps the last initial planner running after an actionable prose-only rejection', () => {
    const state = createRun(input());
    dispatch([state], 1100);
    const group = state.groups[0]!;
    const attempt = group.attempts.at(-1)!;
    const event = {
      kind: 'report' as const,
      group: group.slug,
      seq: attempt.seq,
      report: { verdict: 'done' as const, summary: 'Markdown only', feedback: null },
    };
    expect(() => transition(state, event, 1200)).toThrow(/requires a structured plan revision/);
    expect(attempt.report).toBeNull();
    expect(attempt.status).toBe('running');
    transition(state, { ...event, report: { ...event.report, plan: revision(state) } }, 1300);
    expect(attempt.report?.plan).toBeDefined();
  });

  it('P9-38: ordinary review keeps complete; applied reject is active with prior evidence, then recovery installs a replacement revision', () => {
    const f = rejectedReview();
    expect(f.recovery.input.review?.role).toBe('recovery');
    const report = {
      verdict: 'done' as const,
      summary: 'Repair addressed units',
      feedback: null,
      strategy: {
        summary: 'Repair',
        slices: [{ title: 'Repair A then B', acceptance: 'Both regressions pass' }],
      },
    };
    const event = { kind: 'report' as const, group: f.group.slug, seq: f.recovery.seq, report };
    expect(() => transition(f.state, event, 3000)).toThrow(/structured plan revision/);
    expect(f.recovery.report).toBeNull();
    const plan = revision(f.state);
    plan.revision = 'p2';
    plan.parentRevision = 'p1';
    plan.units[0]!.findingRefs = ['F_A'];
    plan.units[1]!.findingRefs = ['F_B'];
    plan.units.forEach((u) => {
      u.unitRevision += '-repair';
    });
    transition(f.state, { ...event, report: { ...report, plan } }, 3001);
    transition(
      f.state,
      {
        kind: 'attempt_exited',
        group: f.group.slug,
        seq: f.recovery.seq,
        exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
      },
      3002,
    );
    transition(
      f.state,
      { kind: 'commit_succeeded', group: f.group.slug, seq: f.recovery.seq },
      3003,
    );
    dispatch([f.state], 3100);
    for (const [index, ids] of [['F_A'], ['F_B'], []].entries()) {
      const attempt = f.group.attempts.at(-1)!;
      expect(attempt.input.review!.findings.map((x) => x.id)).toEqual(ids);
      completeCurrent(f.state);
      expect(f.group.unitPlan!.cursor).toBe(index + 1);
      if (index < 2) dispatch([f.state], 3200 + index);
    }
    const attempt = f.group.attempts.at(-1)!;
    const incomplete = structuredClone(f.state);
    const incompleteGroup = incomplete.groups[0]!;
    const bSeq = incompleteGroup.unitPlan!.units[1]!.handoff!.seq;
    incompleteGroup.attempts.find((a) => a.seq === bSeq)!.report!.implementation!.resolutions = [];
    finishFinal(
      context(incomplete, verification(incomplete)),
      incompleteGroup.slug,
      attempt.seq,
      ['fresh-receipt'],
      100,
    );
    expect(incompleteGroup.unitPlan!.final!.status).toBe('failed');
    expect(incompleteGroup.unitPlan!.final!.reason).toContain('F_B');
    finishFinal(
      context(f.state, verification(f.state)),
      f.group.slug,
      attempt.seq,
      ['fresh-receipt'],
      100,
    );
    expect(f.group.unitPlan!.final!.status).toBe('passed');
    expect(attempt.report!.finalImplementation!.resolutions.map((x) => x.id)).toEqual([
      'F_A',
      'F_B',
    ]);
  });

  it('retains accepted outside-change handoff authorization across save/reload and advances once after the answer', () => {
    const f = started();
    f.state.run.config.outsideChanges = 'stop';
    const effects = completeCurrent(f.state, ['outside.txt']);
    expect(effects.committed.filter((x) => x.kind === 'commit')).toHaveLength(1);
    expect(f.group.status).toBe('needs_human');
    expect(f.group.pending?.deferredVerdict).toBe(f.attempt.seq);
    expect(f.group.unitPlan!.cursor).toBe(0);
    expect(f.group.unitPlan!.units[0]!.status).toBe('checking');
    const store = temporaryStorage();
    try {
      store.runs.saveRun(f.state);
      const state = store.runs.loadRun(f.state.run.id)!;
      const group = state.groups[0]!;
      const answer = {
        kind: 'answer' as const,
        group: group.slug,
        answer: 'Outside changes reviewed; continue',
      };
      const resumed = transition(state, answer, 2600);
      expect(group.unitPlan!.cursor).toBe(1);
      expect(group.unitPlan!.units[0]!.status).toBe('accepted');
      expect(resumed.some((x) => x.kind === 'commit' || x.kind === 'start_attempt')).toBe(false);
      expect(group.attempts).toHaveLength(2);
      expect(() => transition(state, answer, 2700)).toThrow(/needs_human/);
      expect(group.unitPlan!.cursor).toBe(1);
    } finally {
      store.database.close();
    }
  });

  it('C24-H/P9-36: free text does not approve, explicit changes replan and explicit approval advances once', () => {
    const f = atFinal();
    f.state.run.config.pipelines[0]!.steps.find((x) => x.id === 'code')!.humanReview = true;
    const view = () => managedStep(f.state, f.group, 'code', f.attempt.seq, 2900)!;
    expect(f.group.status).toBe('running');
    const attempts = f.group.attempts.length;
    transition(
      f.state,
      {
        kind: 'unit_final_finished',
        group: f.group.slug,
        seq: f.attempt.seq,
        receiptIds: ['fresh-receipt'],
        elapsedMs: 100,
      },
      2500,
      verification(f.state),
    );
    expect(f.group.unitPlan!.final!.status).toBe('passed');
    expect(f.group.status).toBe('needs_human');
    expect(f.group.humanOnly).toBe('review');
    expect(view()).toMatchObject({ phase: 'active', finalGate: 'passed', currentUnitId: null });
    expect(view().units.every((unit) => unit.status === 'accepted' && unit.handoff)).toBe(true);
    expect(dispatch([f.state], 2600)).toEqual([]);
    expect(() =>
      transition(
        f.state,
        { kind: 'answer', group: f.group.slug, answer: 'approve', by: 'autopilot' },
        2700,
      ),
    ).toThrow(/only for a person/);
    expect(view().phase).toBe('active');
    const prose = {
      kind: 'answer' as const,
      group: f.group.slug,
      answer: 'Do not approve; fix the parser',
    };
    const parked = structuredClone(f.state);
    expect(() => transition(f.state, prose, 2701)).toThrow(/request changes/);
    expect(f.state).toEqual(parked);

    const repair = structuredClone(f.state);
    const repairGroup = repair.groups[0]!;
    const changes = transition(
      repair,
      { ...prose, answer: 'request changes: Fix the parser' },
      2750,
    );
    expect(changes.some((e) => e.kind === 'commit' || e.kind === 'start_attempt')).toBe(false);
    expect(repairGroup.pending).toMatchObject({
      stepIndex: 0,
      feedback: 'Fix the parser',
      recoveryFor: 'review',
    });
    expect(repairGroup.decisions.at(-1)).toMatchObject({
      reviewOutcome: 'changes',
      attemptSeq: f.attempt.seq,
    });
    expect(managedStep(repair, repairGroup, 'code', null, 2750)).toMatchObject({
      phase: 'active',
      finalGate: 'passed',
      planRevision: 'p1',
      units: view().units,
    });
    dispatch([repair], 2760);
    expect(repairGroup.attempts.at(-1)).toMatchObject({
      stepId: 'plan',
      input: { review: { role: 'recovery' }, feedback: 'Fix the parser' },
    });

    const approve = {
      kind: 'answer' as const,
      group: f.group.slug,
      answer: 'approved',
      by: 'human' as const,
    };
    const effects = transition(f.state, approve, 2800);
    expect(f.group.pending?.stepIndex).toBe(2);
    expect(f.group.status).toBe('queued');
    expect(() => transition(f.state, approve, 2801)).toThrow(/needs_human/);
    expect(view()).toMatchObject({ phase: 'complete', finalGate: 'passed', currentUnitId: null });
    expect(f.group.attempts).toHaveLength(attempts);
    expect(effects.some((e) => e.kind === 'commit' || e.kind === 'start_attempt')).toBe(false);
  });
});
