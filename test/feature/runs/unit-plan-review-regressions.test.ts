import { describe, expect, it } from 'vitest';
import { dispatch, transition } from '../../../src/feature/runs/machine/index.ts';
import { createRun } from '../../../src/feature/runs/types/index.ts';
import { finishFinal } from '../../../src/feature/runs/machine/unit-plan/revision.ts';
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
  transition(f.state, { kind: 'commit_succeeded', group: f.group.slug, seq: review.seq }, 2802);
  dispatch([f.state], 2900);
  return { ...f, recovery: f.group.attempts.at(-1)! };
}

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

  it('requires a replacement revision from recovery and scopes resolutions without losing aggregate obligations', () => {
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

  it('asks for humanReview only after final and consumes approval without another writer or commit', () => {
    const f = atFinal();
    f.state.run.config.pipelines[0]!.steps.find((x) => x.id === 'code')!.humanReview = true;
    expect(f.group.status).toBe('running');
    const attempts = f.group.attempts.length;
    const m = context(f.state, verification(f.state));
    finishFinal(m, f.group.slug, f.attempt.seq, ['fresh-receipt'], 100);
    expect(f.group.unitPlan!.final!.status).toBe('passed');
    expect(f.group.status).toBe('needs_human');
    expect(f.group.humanOnly).toBe('review');
    expect(dispatch([f.state], 2600)).toEqual([]);
    expect(() =>
      transition(
        f.state,
        { kind: 'answer', group: f.group.slug, answer: 'approve', by: 'autopilot' },
        2700,
      ),
    ).toThrow(/only for a person/);
    const effects = transition(
      f.state,
      { kind: 'answer', group: f.group.slug, answer: 'approved', by: 'human' },
      2800,
    );
    expect(f.group.pending?.stepIndex).toBe(2);
    expect(f.group.status).toBe('queued');
    expect(f.group.attempts).toHaveLength(attempts);
    expect(effects.some((e) => e.kind === 'commit' || e.kind === 'start_attempt')).toBe(false);
  });
});
