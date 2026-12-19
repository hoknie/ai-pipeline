import { expect, it } from 'vitest';
import { dispatch, transition } from '../../../src/feature/runs/machine/index.ts';
import { emptyObservations } from '../../../src/feature/runs/machine/observations/reduce.ts';
import { managedStep } from '../../../src/feature/runs/services/verification/operator/step.ts';
import { createRun, type RunState } from '../../../src/feature/runs/types/index.ts';
import { config, finish } from './helpers.ts';
import { CONFIG, code, complete, finding, review } from './review/helpers.ts';
import { atFinal, completeCurrent, input, started, verification } from './unit-plan.helpers.ts';
import { temporaryStorage } from '../storage.ts';

it('P9-52: cancellation between units retains queue wall and exact history', () => {
  const request = input({ progressObservations: { v: 1 } });
  request.implementationContinuation!.stepWallMs = 120_000;
  const { state, group, attempt } = started(request);
  const admission = attempt.startedAt;
  completeCurrent(state);
  expect(group.status).toBe('queued');
  expect(group.unitPlan?.cursor).toBe(1);
  const obs = (attempt.observations = emptyObservations('elapsed'));
  obs.durations.process = 100;
  let now = 2500;
  const live = () => managedStep(state, group, 'code', group.attempts.at(-1)!.seq, now)!.time;
  const historical = () => managedStep(state, group, 'code', attempt.seq, now, true)!.time;
  const closed = historical();
  expect(closed.wallMs).toBe(attempt.finishedAt! - admission);
  expect(live().activeMs).toBe(100);
  const queued = live();
  now += 60_000;
  expect(live().wallMs).toBe(queued.wallMs! + 60_000);
  expect(live()).toMatchObject({ wallMs: now - admission, activeMs: 100 });
  expect(historical()).toEqual(closed);
  const beforeCancel = live().wallMs;
  transition(state, { kind: 'cancel', group: group.slug }, now);
  expect(group.status).toBe('cancelled');
  expect(historical()).toEqual(closed);
  expect(live().wallMs).toBe(beforeCancel);
});

function timedPlan() {
  const request = input({ progressObservations: { v: 1 } });
  request.implementationContinuation!.stepWallMs = 120_000;
  return request;
}

it.each(['run cancel', 'provider failure', 'commit failure'] as const)(
  'P9-52: %s stops the open wall, not the writer clock',
  (stop) => {
    const { state, group, attempt } = started(timedPlan());
    const committing = stop === 'commit failure';
    completeCurrent(state, [], !committing);
    expect(group.status).toBe(committing ? 'running' : 'queued');
    if (committing) expect(attempt.report?.handoff).toBe('committing');
    (attempt.observations = emptyObservations('process')).durations.process = 100;
    const now = 62_000;
    const live = (at: number) => managedStep(state, group, 'code', null, at)!.time;
    const exact = () => managedStep(state, group, 'code', attempt.seq, now, true)!.time;
    const history = exact();
    const elapsed = now - attempt.startedAt;
    expect(live(now)).toMatchObject({ wallMs: elapsed, activeMs: 100 });
    if (stop === 'run cancel') transition(state, { kind: 'cancel', group: null }, now);
    else if (committing)
      transition(
        state,
        { kind: 'commit_failed', group: group.slug, seq: attempt.seq, message: 'commit error' },
        now,
      );
    else {
      const writer = state.run.config.pipelines[0]!.steps.find((step) => step.id === 'code')!;
      writer.agent = { runtimeChain: 'by-provider' };
      state.run.provider = 'saved';
      state.run.config.chains.push({
        slug: 'by-provider',
        name: 'No eligible route',
        enabled: true,
        level: 'project',
        mode: 'by_provider',
        runtimes: [
          { provider: 'other', runtime: 'opencode', model: 'anthropic/sonnet', enabled: true },
        ],
      });
      const [failure] = dispatch([state], now);
      expect(failure?.kind).toBe('provider_unavailable');
      if (failure?.kind !== 'provider_unavailable')
        throw new Error('expected queued provider failure');
      transition(state, failure, now);
    }
    expect(group.status).toBe(stop === 'run cancel' ? 'cancelled' : 'failed');
    expect(exact()).toEqual(history);
    expect(live(now + 50_000)).toMatchObject({ wallMs: elapsed, activeMs: 100 });
  },
);

function finalClock() {
  const { state, group, attempt } = atFinal(timedPlan());
  (attempt.observations = emptyObservations('process')).durations.process = 0;
  const first = group.attempts.find((candidate) => candidate.stepId === 'code')!;
  const exit = {
    kind: 'unit_final_finished' as const,
    group: group.slug,
    seq: attempt.seq,
    receiptIds: [],
    elapsedMs: 80,
  };
  const live = (at: number) => managedStep(state, group, 'code', null, at)!;
  return { state, group, attempt, first, exit, live };
}

it.each(['error', 'revoked', 'interrupted', 'cancelled'] as const)(
  'P9-52: final gate %s closes elapsed at the terminal edge',
  (reason) => {
    const f = finalClock();
    const now = 62_000;
    const elapsed = now - f.first.startedAt;
    expect(f.live(now)).toMatchObject({
      finalGate: 'running',
      time: { wallMs: elapsed, activeMs: 0 },
    });
    if (reason === 'error') transition(f.state, { ...f.exit, problem: 'gate failed' }, now);
    else if (reason === 'revoked') transition(f.state, { kind: 'hold', hold: 'frozen' }, now);
    else if (reason === 'interrupted') transition(f.state, { kind: 'interrupted' }, now);
    else transition(f.state, { kind: 'cancel', group: f.group.slug }, now);
    expect(f.group.status).toBe(reason === 'cancelled' ? 'cancelled' : 'failed');
    expect(f.group.unitPlan?.final?.status).toBe('failed');
    transition(f.state, { ...f.exit, problem: 'late completion' }, now + 1000);
    expect(f.live(now + 4000)).toMatchObject({
      finalGate: 'failed',
      time: { wallMs: elapsed, activeMs: 0 },
    });
  },
);

it('P9-52: SQLite reload and final retry reopen and reclose wall without a new writer', () => {
  const f = finalClock();
  const firstStop = 62_000;
  const secondStop = 67_000;
  const before = managedStep(f.state, f.group, 'code', f.attempt.seq, firstStop, true)!.time;
  expect(before).toMatchObject({ wallMs: null, activeMs: 0 });
  transition(f.state, { ...f.exit, problem: 'first failure' }, firstStop);
  const store = temporaryStorage();
  try {
    store.runs.saveRun(f.state);
    const loaded = store.runs.loadRun(f.state.run.id)!;
    const group = loaded.groups[0]!;
    const view = (at: number) => managedStep(loaded, group, 'code', null, at)!;
    const retryAt = firstStop + 2000;
    expect(view(retryAt).time.wallMs).toBe(firstStop - f.first.startedAt);
    expect(transition(loaded, { kind: 'retry', group: group.slug }, retryAt)).toEqual([
      expect.objectContaining({ kind: 'run_unit_final' }),
    ]);
    expect(view(retryAt)).toMatchObject({
      finalGate: 'running',
      time: { wallMs: retryAt - f.first.startedAt, activeMs: 0 },
    });
    const finalAttempt = group.unitPlan!.final!.attempt;
    transition(
      loaded,
      { ...f.exit, finalAttempt: finalAttempt - 1, problem: 'stale first completion' },
      retryAt + 500,
    );
    expect(group.status).toBe('running');
    transition(loaded, { ...f.exit, finalAttempt, problem: 'second failure' }, secondStop);
    expect(view(secondStop + 1000).time.wallMs).toBe(secondStop - f.first.startedAt);
    expect(group.attempts.map((attempt) => attempt.seq)).toEqual(
      f.group.attempts.map((attempt) => attempt.seq),
    );
    expect(
      managedStep(loaded, group, 'code', f.attempt.seq, secondStop + 1000, true)!.time,
    ).toEqual(before);
    store.runs.saveRun(loaded);
    const reloaded = store.runs.loadRun(loaded.run.id)!;
    expect(
      managedStep(reloaded, reloaded.groups[0]!, 'code', null, secondStop + 9000)!.time.wallMs,
    ).toBe(secondStop - f.first.startedAt);
  } finally {
    store.database.close();
  }
});

it('P9-52: persisted wall zero differs from a legacy terminal row without the fact', () => {
  const { state, group, attempt } = started(timedPlan());
  (attempt.observations = emptyObservations('zero')).durations.process = 0;
  transition(state, { kind: 'cancel', group: group.slug }, attempt.startedAt);
  const view = (s: RunState) => managedStep(s, s.groups[0]!, 'code', null, 62_000)!.time;
  // Remove only the new fact as if this snapshot was written by the previous schema.
  const legacy = structuredClone(state);
  const legacyGroup: { managedTerminalAt?: number } = legacy.groups[0]!;
  delete legacyGroup.managedTerminalAt;
  transition(legacy, { kind: 'cancel', group: group.slug }, 62_000);
  expect(view(state)).toMatchObject({ wallMs: 0, activeMs: 0 });
  expect(view(legacy)).toMatchObject({ wallMs: null, activeMs: 0 });
});

it('P9-46/P9-49: live wall includes a minute between units and survives new admission; history is fixed', () => {
  const request = input({ progressObservations: { v: 1 } });
  request.implementationContinuation!.stepWallMs = 120_000;
  const { state, group, attempt } = started(request);
  const admission = attempt.startedAt;
  completeCurrent(state);
  expect(group.status).toBe('queued');
  expect(group.unitPlan?.cursor).toBe(1);
  const obs = (attempt.observations = emptyObservations('elapsed'));
  obs.durations.process = 100;
  let now = 2500;
  const live = () => managedStep(state, group, 'code', group.attempts.at(-1)!.seq, now)!.time;
  const historical = () => managedStep(state, group, 'code', attempt.seq, now, true)!.time;
  const closed = historical();
  expect(closed.wallMs).toBe(attempt.finishedAt! - admission);
  expect(live().activeMs).toBe(100);
  const queued = live();
  now += 60_000;
  expect(live().wallMs).toBe(queued.wallMs! + 60_000);
  expect(live()).toMatchObject({ wallMs: now - admission, activeMs: 100 });
  expect(historical()).toEqual(closed);
  dispatch([state], now);
  expect(group.attempts.at(-1)!.seq).toBeGreaterThan(attempt.seq);
  expect(group.status).toBe('running');
  expect(live().wallMs).toBe(now - admission);
  expect(historical()).toEqual(closed);
  attempt.startedAt = Number.NaN;
  expect(live().wallMs).toBeNull();
  expect(historical().wallMs).toBeNull();
});

function standalone(continuation: boolean, humanReview = false, outsideChanges: string[] = []) {
  const text = CONFIG.replace('stagnant_rounds: 2', 'stagnant_rounds: 1');
  const request = input({
    config: config(
      text.replace('    feature:\n', '    feature:\n      continuation_envelope: { version: 1 }\n'),
    ),
    groups: [{ title: 'Group 1', task: 'Implement parser' }],
    unitPlan: undefined,
    singleUnit: {
      v: 1,
      stepId: 'code',
      unitId: 'parser',
      planRevision: 'p1',
      unitRevision: 'u1',
      inputRev: 'i1',
      budgetMs: 10000,
    },
  });
  request.config.pipelines[0]!.steps.find((step) => step.id === 'code')!.humanReview = humanReview;
  if (outsideChanges.length) request.config.outsideChanges = 'stop';
  request.implementationContinuation = continuation
    ? { ...request.implementationContinuation!, maxContinuations: 0 }
    : undefined;
  const state = createRun(request);
  const group = state.groups[0]!;
  dispatch([state], 1100);
  finish(state, 'done', { now: 1200 });
  dispatch([state], 1300);
  code(state, outsideChanges);
  const view = (seq: number | null = null) =>
    managedStep(state, group, 'code', seq, 4000, seq !== null)!;
  return { state, group, view };
}

function waitingWriter() {
  const { state, group } = standalone(false, true);
  const attempt = group.attempts.at(-1)!;
  const approvedAt = 62_000;
  const decision = { kind: 'answer' as const, group: group.slug, answer: 'approve' };
  const live = (now: number) => managedStep(state, group, 'code', null, now)!;
  const history = (now: number) => managedStep(state, group, 'code', attempt.seq, now, true)!;
  return { state, group, attempt, approvedAt, decision, live, history };
}

it.each(['standalone', 'unitPlan'] as const)(
  'P9-52: %s can be cancelled after a handoff while human approval waits',
  (scope) => {
    const now = 62_000;
    const f = scope === 'standalone' ? waitingWriter() : finalClock();
    if ('exit' in f) {
      f.state.run.config.pipelines[0]!.steps.find((step) => step.id === 'code')!.humanReview = true;
      transition(
        f.state,
        { ...f.exit, receiptIds: ['fresh-receipt'] },
        3000,
        verification(f.state),
      );
      expect(f.group.unitPlan?.final?.status).toBe('passed');
    }
    expect(f.group).toMatchObject({ status: 'needs_human', humanOnly: 'review' });
    const before = f.live(now).time;
    const historical = () =>
      managedStep(f.state, f.group, 'code', f.attempt.seq, now + 4000, true)!.time;
    const history = historical();
    expect(f.live(now).phase).toBe('active');
    transition(f.state, { kind: 'cancel', group: f.group.slug }, now);
    expect(f.group.status).toBe('cancelled');
    expect(historical()).toEqual(history);
    expect(f.live(now + 4000)).toMatchObject({ phase: 'active', time: before });
    if (scope === 'unitPlan') {
      // A passed final gate has no next unit. Ordinary Retry still checks the admission wallet.
      const cancelled = structuredClone(f.state);
      expect(() => transition(f.state, { kind: 'retry', group: f.group.slug }, now + 5000)).toThrow(
        'implementation continuation budget: unit_agent',
      );
      expect(f.state).toEqual(cancelled);
      return;
    }
    transition(f.state, { kind: 'retry', group: f.group.slug }, now + 5000);
    expect(f.group).toMatchObject({ status: 'needs_human', humanOnly: 'review' });
    expect(f.live(now + 5000).time.wallMs).toBe(before.wallMs! + 5000);
  },
);

it.each(['standalone', 'unitPlan'] as const)(
  'P9-52: %s outside-change deferral keeps the handoff clock open until cancellation',
  (scope) => {
    const outside = ['README.md'];
    const f = scope === 'standalone' ? standalone(false, false, outside) : started(timedPlan());
    if (scope === 'unitPlan') {
      f.state.run.config.outsideChanges = 'stop';
      completeCurrent(f.state, outside);
    }
    const attempt = f.group.attempts.at(-1)!;
    expect(f.group).toMatchObject({
      status: 'needs_human',
      pending: { deferredVerdict: attempt.seq },
    });
    const now = 62_000;
    const live = (at: number) => managedStep(f.state, f.group, 'code', null, at)!;
    const elapsed = now - attempt.startedAt;
    expect(live(now)).toMatchObject({ phase: 'active', time: { wallMs: elapsed, activeMs: null } });
    transition(f.state, { kind: 'cancel', group: f.group.slug }, now);
    expect(live(now + 4000)).toMatchObject({
      phase: 'active',
      status: 'cancelled',
      time: { wallMs: elapsed, activeMs: null },
    });
  },
);

it('P9-52: later merge and terminal events do not replace a successful approval endpoint', () => {
  const f = waitingWriter();
  const now = f.approvedAt;
  const elapsed = f.live(now).time.wallMs;
  transition(f.state, f.decision, now);
  dispatch([f.state], now + 3000);
  const seq = f.group.attempts.at(-1)!.seq;
  const edge = { group: f.group.slug, seq };
  transition(
    f.state,
    {
      ...edge,
      kind: 'report',
      report: {
        verdict: 'done',
        summary: 'Verified',
        feedback: null,
        review: { findings: [], resolved: [] },
      },
    },
    now + 4000,
  );
  transition(
    f.state,
    {
      ...edge,
      kind: 'attempt_exited',
      exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
    },
    now + 4001,
  );
  transition(f.state, { ...edge, kind: 'commit_succeeded' }, now + 4002);
  dispatch([f.state], now + 5000);
  finish(f.state, 'done', { now: now + 6000 });
  expect(f.group.status).toBe('merging');
  transition(
    f.state,
    { kind: 'merge_finished', group: f.group.slug, outcome: { kind: 'merged', commit: 'abc' } },
    now + 7000,
  );
  expect(f.group.status).toBe('merged');
  transition(f.state, { kind: 'cancel', group: null }, now + 8000);
  expect(f.live(now + 9000)).toMatchObject({ phase: 'complete', time: { wallMs: elapsed } });
});

it('P9-49: late standalone approval freezes live wall at the observed wait', () => {
  const f = waitingWriter();
  expect(f.group.humanOnly).toBe('review');
  const elapsed = f.approvedAt - f.attempt.startedAt;
  expect(f.live(f.approvedAt)).toMatchObject({ phase: 'active', time: { wallMs: elapsed } });
  transition(f.state, f.decision, f.approvedAt);
  expect(f.group.status).toBe('queued');
  expect(f.live(f.approvedAt)).toMatchObject({ phase: 'complete', time: { wallMs: elapsed } });
});

it('P9-49: delayed review dispatch and subsequent reads leave elapsed and exact history fixed', () => {
  const f = waitingWriter();
  const prior = f.history(f.approvedAt).time;
  expect(prior.wallMs).toBe(f.attempt.finishedAt! - f.attempt.startedAt);
  transition(f.state, f.decision, f.approvedAt);
  dispatch([f.state], f.approvedAt + 3000);
  expect(f.group.attempts.at(-1)?.stepId).toBe('review');
  expect(f.history(f.approvedAt + 63_000).time).toEqual(prior);
  const elapsed = f.approvedAt - f.attempt.startedAt;
  expect([
    f.live(f.approvedAt + 3000).time.wallMs,
    f.live(f.approvedAt + 63_000).time.wallMs,
  ]).toEqual([elapsed, elapsed]);
});

it('P9-49: without human review the commit closes live wall; old reports cannot prove that endpoint', () => {
  const { state, group, view } = standalone(false);
  const attempt = group.attempts.at(-1)!;
  state.run.progressObservations = { v: 1 };
  attempt.observations = emptyObservations('writer');
  attempt.observations.durations.process = 0;
  // The harness commits at 2001, one millisecond after the writer exits.
  expect(view().time).toMatchObject({ wallMs: 701, activeMs: 0 });
  const history = view(attempt.seq).time;
  expect(history).toMatchObject({ wallMs: 700, activeMs: 0 });
  delete attempt.report!.managedStepCompletedAt;
  expect(view()).toMatchObject({ phase: 'complete', time: { wallMs: null, activeMs: 0 } });
  expect(view(attempt.seq).time).toEqual(history);
});

it('P9-49: invalid approval does not stop the clock; a valid retry survives SQLite reload', () => {
  const f = waitingWriter();
  const store = temporaryStorage();
  try {
    expect(() =>
      transition(f.state, { ...f.decision, answer: 'not approved' }, f.approvedAt),
    ).toThrow(/request changes/);
    const retryAt = f.approvedAt + 1000;
    const elapsed = retryAt - f.attempt.startedAt;
    expect(f.live(retryAt)).toMatchObject({ phase: 'active', time: { wallMs: elapsed } });
    transition(f.state, f.decision, retryAt);
    store.runs.saveRun(f.state);
    const loaded = store.runs.loadRun(f.state.run.id)!;
    const group = loaded.groups[0]!;
    expect(group.decisions.filter((decision) => decision.reviewOutcome === 'approve')).toHaveLength(
      1,
    );
    expect(managedStep(loaded, group, 'code', null, retryAt + 60_000)).toMatchObject({
      phase: 'complete',
      time: { wallMs: elapsed },
    });
  } finally {
    store.database.close();
  }
});

it('P9-37: exact standalone ack is accepted while human review waits, and survives ordinary following review', () => {
  const { state, group, view } = standalone(false, true);
  const owner = group.attempts.at(-1)!;
  expect(group.humanOnly).toBe('review');
  expect(view()).toMatchObject({
    phase: 'active',
    claim: { accepted: true },
    units: [{ handoff: { seq: owner.seq } }],
  });
  expect(dispatch([state], 2000)).toEqual([]);
  const decision = { kind: 'answer' as const, group: group.slug, answer: 'approve' };
  const effects = transition(state, decision, 2100);
  expect(effects).toEqual([]);
  expect(group.decisions.at(-1)).toMatchObject({ attemptSeq: owner.seq, reviewOutcome: 'approve' });
  expect(() => transition(state, decision, 2150)).toThrow(/needs_human/);
  dispatch([state], 2200);
  expect(group.attempts.at(-1)?.stepId).toBe('review');
  expect(view()).toMatchObject({
    phase: 'complete',
    claim: { accepted: true },
    units: [{ handoff: { seq: owner.seq } }],
  });
});

it('C25-B: a budget stop before the returned writer is admitted keeps its old ack historical', () => {
  const { state, group, view } = standalone(true);
  const owner = group.attempts.at(-1)!;
  const history = view(owner.seq);
  expect(history.units[0]?.handoff?.seq).toBe(owner.seq);
  dispatch([state], 2100);
  expect(view()).toMatchObject({ phase: 'complete', claim: { accepted: true } });
  review(state, [finding()]);
  expect(group.status).toBe('queued');
  expect(view().units[0]?.handoff).toBeNull();
  expect(dispatch([state], 2400)).toEqual([]);
  expect(group.attempts.filter((attempt) => attempt.stepId === 'code')).toEqual([owner]);
  expect(view()).toMatchObject({
    phase: 'active',
    status: 'needs_human',
    reasonCode: 'max_continuations',
    currentUnitId: 'parser',
    claim: null,
    units: [{ handoff: null }],
  });
  expect(view(owner.seq)).toEqual(history);
});

function stagedRejection(state: RunState) {
  const group = state.groups[0]!;
  const reviewer = group.attempts.at(-1)!;
  const event = { group: group.slug, seq: reviewer.seq };
  transition(
    state,
    {
      kind: 'report',
      ...event,
      report: {
        verdict: 'rejected',
        summary: 'Review still finds the invariant broken',
        feedback: null,
        review: { findings: [finding()], resolved: [] },
      },
    },
    2500,
  );
  return {
    reviewer,
    exit: () =>
      transition(
        state,
        {
          kind: 'attempt_exited',
          ...event,
          exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
        },
        2600,
      ),
    ack: () => transition(state, { kind: 'commit_succeeded', ...event }, 2700),
  };
}

it('C26-R: pending review keeps the handoff, but its routed rejection retires it during strategy recovery', () => {
  const { state, group, view } = standalone(false);
  dispatch([state], 2100);
  review(state, [finding()]);
  dispatch([state], 2200);
  const owner = group.attempts.at(-1)!;
  code(state);
  const history = view(owner.seq);
  expect(history.units[0]?.handoff?.seq).toBe(owner.seq);
  dispatch([state], 2300);
  const rejected = stagedRejection(state);
  expect(rejected.reviewer.input.review?.revision?.implementationSeq).toBe(owner.seq);
  expect(view().units[0]?.handoff).toEqual(history.units[0]?.handoff);
  rejected.exit();
  expect(rejected.reviewer.report?.handoff).toBe('committing');
  expect(view()).toMatchObject({ phase: 'complete', claim: { accepted: true } });
  rejected.ack();
  expect(group.pending?.recoveryFor).toBe('review');
  expect(view()).toMatchObject({ phase: 'active', claim: null, units: [{ handoff: null }] });

  expect(dispatch([state], 2800)).toHaveLength(1);
  expect(group.attempts.at(-1)?.input.review?.role).toBe('recovery');
  expect(view()).toMatchObject({ phase: 'active', claim: null, units: [{ handoff: null }] });
  expect(view(owner.seq)).toEqual(history);
  complete(state, {
    verdict: 'done',
    summary: 'A narrower strategy',
    feedback: null,
    strategy: {
      summary: 'Address state preservation',
      slices: [{ title: 'Round trip', acceptance: 'Preserve null' }],
    },
  });
  dispatch([state], 2900);
  const replacement = group.attempts.at(-1)!;
  expect(replacement.seq).toBeGreaterThan(owner.seq);
  expect(view().units[0]?.handoff).toBeNull();
  code(state);
  expect(view().units[0]?.handoff?.seq).toBe(replacement.seq);
  expect(view(owner.seq)).toEqual(history);
});
