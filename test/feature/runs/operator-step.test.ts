import { expect, it } from 'vitest';
import type { Event } from '../../../src/feature/runs/machine/events.ts';
import { dispatch, transition } from '../../../src/feature/runs/machine/index.ts';
import {
  finishFinal,
  installPlan,
  projectUnitStatus,
} from '../../../src/feature/runs/machine/unit-plan/revision.ts';
import { managedStep } from '../../../src/feature/runs/services/verification/operator/step.ts';
import { createRun, singleUnitScope } from '../../../src/feature/runs/types/index.ts';
import { config, finish } from './helpers.ts';
import { CONFIG, code, finding, review } from './review/helpers.ts';
import { atFinal, context, input, started, verification } from './unit-plan.helpers.ts';

it('P9-04: projects the plan and handoff addressed by seq after a retry and plan replacement', () => {
  const { state, group, attempt } = started();
  const first = group.unitPlan!.revision.units[0]!;
  attempt.status = 'failed';
  attempt.report = { verdict: 'done', summary: 'Unconfirmed attempt', feedback: null };
  const retry = structuredClone(attempt);
  retry.seq++;
  retry.status = 'finished';
  retry.report = { verdict: 'done', summary: 'Later handoff', feedback: null, handoff: 'accepted' };
  group.attempts.push(retry);
  Object.assign(group.unitPlan!.units[0]!, {
    status: 'accepted',
    handoff: { seq: retry.seq, revision: 'p1', receiptIds: ['later'] },
  });
  const historical = () => managedStep(state, group, 'code', attempt.seq, 3000, true)!;
  const beforeReplacement = historical();
  expect(beforeReplacement).toMatchObject({
    historical: true,
    planRevision: 'p1',
    status: 'failed',
    claim: { summary: 'Unconfirmed attempt', accepted: false },
  });
  expect(beforeReplacement.units[0]).toMatchObject({
    criteria: first.criteria,
    status: 'failed',
    handoff: null,
  });
  expect(managedStep(state, group, 'code', retry.seq, 3000, true)?.units[0]?.handoff).toMatchObject(
    { seq: retry.seq, receiptIds: ['later'] },
  );
  const next = structuredClone(group.unitPlan!.revision);
  next.parentRevision = 'p1';
  next.revision = 'p2';
  next.units[0]!.criteria = ['different criterion'];
  installPlan(group, next);
  expect(historical()).toEqual(beforeReplacement);
  expect(managedStep(state, group, 'code', retry.seq, 3000)?.units[0]?.criteria).toEqual([
    'different criterion',
  ]);
});

it.each(['pending', 'running', 'failed', 'passed'] as const)(
  'P9-12: projects the %s final gate separately from accepted units',
  (gate) => {
    const { state, group, attempt } = atFinal();
    const facts = verification(state);
    if (gate === 'pending') group.unitPlan!.final!.status = 'pending';
    if (gate === 'failed' || gate === 'passed')
      finishFinal(
        context(state, facts),
        group.slug,
        attempt.seq,
        [facts.receipts[0]!.id],
        20,
        gate === 'failed' ? 'Gate failed' : undefined,
      );
    const result = managedStep(state, group, 'code', attempt.seq, 3000)!;
    expect(result.units.every((unit) => unit.handoff)).toBe(true);
    expect(result).toMatchObject({
      phase: gate === 'passed' ? 'complete' : 'active',
      finalGate: gate,
      currentUnitId: null,
    });
    if (gate === 'failed') expect(result.reason).toBe('Gate failed');
  },
);

it('C12-H/C30-P: a review return keeps the old standalone ack; only the new exact ack adds submitted paths', () => {
  const state = createRun(
    input({
      config: config(CONFIG),
      groups: [{ title: 'Group 1', task: 'Implement parser' }],
      unitPlan: undefined,
      implementationContinuation: undefined,
      singleUnit: {
        v: 1,
        stepId: 'code',
        unitId: 'parser',
        planRevision: 'p1',
        unitRevision: 'u1',
        inputRev: 'i1',
        budgetMs: 10000,
      },
    }),
  );
  const group = state.groups[0]!;
  dispatch([state], 1100);
  finish(state, 'done', { now: 1200 });
  dispatch([state], 1300);
  const original = group.attempts.at(-1)!;
  code(state);
  const current = (seq = group.attempts.findLast((a) => a.stepId === 'code')!.seq) =>
    managedStep(state, group, 'code', seq, 4000)!;
  const history = () => managedStep(state, group, 'code', original.seq, 4000, true)!;
  const originalView = history();
  expect(originalView.units[0]?.handoff).toMatchObject({
    seq: original.seq,
    revision: 'p1',
    paths: null,
  });
  expect(current()).toMatchObject({ phase: 'complete', claim: { accepted: true } });

  dispatch([state], 2100);
  expect(current().phase).toBe('complete');
  const issue = finding();
  review(state, [issue]);
  expect(current()).toMatchObject({
    phase: 'active',
    status: 'queued',
    currentUnitId: 'parser',
    claim: null,
    units: [{ status: 'queued', handoff: null }],
  });
  expect(history()).toEqual(originalView);

  dispatch([state], 2400);
  const retry = group.attempts.at(-1)!;
  expect(retry.input.singleUnit?.unitId).toBe('parser');
  expect(current(original.seq)).toMatchObject({
    phase: 'active',
    status: 'running',
    claim: null,
    units: [{ status: 'running', handoff: null }],
  });
  const scope = singleUnitScope(state, group, retry)!;
  transition(state, { kind: 'unit_spawn_claimed', scope }, 2500);
  transition(
    state,
    {
      kind: 'report',
      group: group.slug,
      seq: retry.seq,
      report: {
        verdict: 'done',
        summary: 'Resolved review finding',
        feedback: null,
        implementation: {
          files: ['form.ts'],
          resolutions: [{ id: issue.id, change: 'Preserved null', tests: 'Round-trip regression' }],
          checks: original.report!.implementation!.checks,
        },
      },
    },
    2600,
  );
  transition(
    state,
    {
      kind: 'attempt_exited',
      group: group.slug,
      seq: retry.seq,
      exit: {
        sessionId: null,
        usage: null,
        failure: null,
        outsideChanges: [],
        writerTreeExited: true,
      },
    },
    2700,
  );
  expect(retry.report?.handoff).toBe('committing');
  const submission = { head: 'submitted-head', content: 'verified-content', paths: ['actual.ts'] };
  transition(
    state,
    { kind: 'commit_succeeded', group: group.slug, seq: original.seq, submission },
    2800,
  );
  expect(current()).toMatchObject({
    phase: 'active',
    claim: { summary: 'Resolved review finding', accepted: false },
    units: [{ status: 'running', handoff: null }],
  });
  expect(original.report?.submission).toBeUndefined();
  expect(retry.report?.submission).toBeUndefined();

  transition(
    state,
    { kind: 'commit_succeeded', group: group.slug, seq: retry.seq, submission },
    2900,
  );
  expect(retry.report?.submission).toEqual(submission);
  expect(retry.report?.submission).not.toBe(submission);
  expect(current()).toMatchObject({
    phase: 'complete',
    claim: { summary: 'Resolved review finding', accepted: true },
    units: [
      { status: 'accepted', handoff: { seq: retry.seq, revision: 'p1', paths: ['actual.ts'] } },
    ],
  });
  expect(
    managedStep(state, group, 'code', retry.seq, 4000, true)?.units[0]?.handoff?.paths,
  ).toEqual(['actual.ts']);
  expect(history()).toEqual(originalView);
});

it('P9-13: uses the same admission for revocation and exit, and retains the blocked question', () => {
  const { state, group, attempt } = started();
  const newWriter = group.singleUnit!.admissions[0]!;
  group.singleUnit!.admissions.unshift({
    ...newWriter,
    attemptSeq: attempt.seq - 1,
    revoked: true,
    exited: true,
    spawned: true,
    runtimeExited: true,
  });
  const current = () => managedStep(state, group, 'code', attempt.seq, 3000)!;
  expect(current().reasonCode).toBeUndefined();
  newWriter.revoked = true;
  expect(current().reasonCode).toBe('awaiting-writer-exit');
  group.status = 'needs_human';
  group.reason = null;
  group.question = 'May the unit touch this file?';
  projectUnitStatus(context(state));
  expect(current().reason).toBe(group.question);
  expect(current().units[0]).toMatchObject({ status: 'blocked', reason: group.question });
});

it.each(['tree', 'runtime'] as const)(
  'C13-X/C13-Q: a timeout with %s exit first keeps the two fences distinct through retry',
  (first) => {
    const request = input();
    const { state, group, attempt, scope } = started({
      ...request,
      implementationContinuation: { ...request.implementationContinuation!, automatic: false },
    });
    const view = () => managedStep(state, group, 'code', group.attempts.at(-1)!.seq, 4000)!;
    const history = () => managedStep(state, group, 'code', attempt.seq, 4000, true)!;
    const retry = { kind: 'retry', group: group.slug } as const;
    const tree = {
      kind: 'unit_writer_exited',
      scope,
      elapsedMs: 2000,
    } as const;
    const runtime = {
      kind: 'attempt_exited',
      group: group.slug,
      seq: attempt.seq,
      exit: {
        sessionId: null,
        usage: { inputTokens: 100, outputTokens: 0 },
        failure: null,
        outsideChanges: [],
        writerTreeExited: false,
      },
    } satisfies Event;
    transition(state, { kind: 'unit_spawn_claimed', scope }, 1500);
    transition(state, { kind: 'timed_out', group: group.slug, seq: attempt.seq }, 3400);
    expect(view().reasonCode).toBe('awaiting-writer-exit');
    expect(view().reason).not.toBe('timeout');
    expect(view().previousFailure).toEqual({ seq: attempt.seq, reason: 'timeout' });
    expect(view().units[0]).toMatchObject({ status: 'blocked' });
    expect(view().units[0]).not.toHaveProperty('reason');
    expect(history().reason).toBe('timeout');
    expect(() => transition(state, retry, 3401)).toThrow(/writer exit is unknown/);

    transition(state, first === 'tree' ? tree : runtime, 3402);
    expect(view().reasonCode).toBe(
      first === 'tree' ? 'awaiting-runtime-exit' : 'awaiting-writer-exit',
    );
    expect(view().previousFailure).toEqual({ seq: attempt.seq, reason: 'timeout' });
    expect(history().reason).toBe('timeout');
    expect(() => transition(state, retry, 3403)).toThrow(
      first === 'tree' ? /runtime exit telemetry is pending/ : /writer exit is unknown/,
    );

    transition(state, first === 'tree' ? runtime : tree, 3404);
    expect(view().reasonCode).toBe('ready_to_continue');
    transition(state, retry, 3405);
    expect(view()).toMatchObject({ status: 'queued', reason: null });
    expect(view().reasonCode).toBeUndefined();
    expect(view().previousFailure).toBeUndefined();
    expect(view().units[0]?.status).toBe('queued');
    expect(view().units[0]).not.toHaveProperty('reason');
    expect(dispatch([state], 3406)).toHaveLength(1);
    expect(view()).toMatchObject({
      status: 'running',
      reason: null,
    });
    expect(view().units[0]?.status).toBe('active');
    expect(view().reasonCode).toBeUndefined();
    expect(view().units[0]).not.toHaveProperty('reason');
    expect(group.unitPlan!.units[0]).not.toHaveProperty('reason');
    expect(history().reason).toBe('timeout');
  },
);

it.each(['May the unit touch this file?', 'awaiting-writer-exit'])(
  'C17-L/C29-Q: preserves blocked question %s and shows queued after the real answer',
  (question) => {
    const { state, group, attempt, scope } = started();
    const view = () => managedStep(state, group, 'code', group.attempts.at(-1)!.seq, 3000)!;
    transition(state, { kind: 'unit_spawn_claimed', scope }, 1500);
    const sessionId = 'question-writer';
    transition(
      state,
      { kind: 'attempt_session', group: group.slug, seq: attempt.seq, sessionId },
      1501,
    );
    transition(
      state,
      {
        kind: 'report',
        group: group.slug,
        seq: attempt.seq,
        report: {
          verdict: 'needs_human',
          summary: 'External blocker',
          feedback: question,
          humanOnly: true,
        },
      },
      1600,
    );
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: group.slug,
        seq: attempt.seq,
        exit: {
          sessionId,
          usage: { inputTokens: 10, outputTokens: 0 },
          failure: null,
          outsideChanges: [],
          writerTreeExited: true,
          writerElapsedMs: 500,
        },
      },
      2000,
    );
    expect(view()).toMatchObject({
      status: 'needs_human',
      reason: question,
    });
    expect(view().units[0]).toMatchObject({ status: 'blocked', reason: question });
    expect(view().reasonCode).toBeUndefined();
    transition(state, { kind: 'answer', group: group.slug, answer: 'Yes.' }, 2100);
    const savedUnit = structuredClone(group.unitPlan!.units[0]);
    const attempts = group.attempts.length;
    expect(view()).toMatchObject({ status: 'queued', reason: null });
    expect(view().units.map((unit) => unit.status)).toEqual(['queued', 'planned', 'planned']);
    expect(view().units[0]).not.toHaveProperty('reason');
    expect(view().units[0]?.handoff).toBeNull();
    expect(group.unitPlan!.units[0]).toEqual(savedUnit);
    expect(group.attempts).toHaveLength(attempts);
    expect(dispatch([state], 2200)).toHaveLength(1);
    expect(view()).toMatchObject({
      status: 'running',
      reason: null,
    });
    expect(view().units[0]?.status).toBe('active');
    expect(view().units[0]).not.toHaveProperty('reason');
    expect(group.decisions.at(-1)).toMatchObject({ question, answer: 'Yes.' });
  },
);
