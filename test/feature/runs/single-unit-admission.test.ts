import { describe, expect, it } from 'vitest';
import {
  createRun,
  singleUnitScope,
  singleUnitView,
  assertUnitScope,
  type SingleUnitDescriptor,
} from '../../../src/feature/runs/types/index.ts';
import { dispatch, transition } from '../../../src/feature/runs/machine/index.ts';
import { admitUnit } from '../../../src/feature/runs/machine/unit/admission.ts';
import { managedStep } from '../../../src/feature/runs/services/verification/operator/step.ts';
import { CONFIG } from './review/helpers.ts';
import { config, finish } from './helpers.ts';
import { temporaryStorage } from '../storage.ts';
import { RunEngine } from '../../../src/feature/runs/services/engine.ts';
import type { RunStates } from '../../../src/feature/runs/services/states.ts';
import type { Effect } from '../../../src/feature/runs/machine/index.ts';
import { atFinal } from './unit-plan.helpers.ts';

const descriptor: SingleUnitDescriptor = {
  v: 1,
  stepId: 'code',
  unitId: 'parser',
  planRevision: 'p7',
  unitRevision: 'u3',
  inputRev: 'i9',
  budgetMs: 10000,
};

function fixture(singleUnit: SingleUnitDescriptor | null = descriptor, groups = 1) {
  const state = createRun({
    id: 'unit00000001',
    repository: '/repo',
    pipeline: 'feature',
    number: 1,
    config: config(CONFIG),
    baseCommit: 'abc',
    dirtyWarning: false,
    now: 1000,
    split: false,
    groups: Array.from({ length: groups }, (_, index) => ({
      title: `Group ${index}`,
      task: 'implement parser',
    })),
    ...(singleUnit ? { singleUnit } : {}),
  });
  dispatch([state], 1000);
  for (const group of state.groups) finish(state, 'done', { slug: group.slug });
  return state;
}

function started() {
  const state = fixture();
  dispatch([state], 1000);
  const group = state.groups[0]!;
  const attempt = group.attempts.at(-1)!;
  const scope = singleUnitScope(state, group, attempt)!;
  return { state, group, attempt, scope };
}

function engineFor(
  state: ReturnType<typeof fixture>,
  write: () => void = () => {},
  now: () => number = () => 4000,
) {
  const effects: Effect[] = [];
  const engine = new RunEngine({
    states: { all: () => [state], write } as unknown as RunStates,
    now,
    wakeMarginMs: 0,
    queue: { runChanged() {}, wakeMoments: () => [] } as never,
    observe: { request() {} } as never,
    notify: { runChanged() {} },
    publish: { runSaved() {} } as never,
    network: () => ({ up: true }) as never,
  });
  engine.attach({
    perform: async (_state, items) => {
      effects.push(...items);
    },
    busy: () => false,
    stopAll: async () => {},
  });
  return { engine, effects };
}

it('P9-52: a failed durable final edge or Retry restores the live wall boundary', async () => {
  const { state, group, attempt } = atFinal();
  const first = group.attempts.find((candidate) => candidate.stepId === 'code')!;
  let now = 4000;
  let refuse = true;
  const { engine, effects } = engineFor(
    state,
    () => {
      if (refuse) throw new Error('terminal write failed');
    },
    () => now,
  );
  const failure = {
    kind: 'unit_final_finished' as const,
    group: group.slug,
    seq: attempt.seq,
    receiptIds: [],
    elapsedMs: 80,
    problem: 'gate failed',
  };
  const wall = () => managedStep(state, group, 'code', null, now)!.time.wallMs;
  try {
    const open = structuredClone(state);
    await expect(engine.apply(state, failure)).rejects.toThrow('terminal write failed');
    expect(state).toEqual(open);
    expect(effects).toEqual([]);
    now += 200;
    const elapsed = now - first.startedAt;
    expect(wall()).toBe(elapsed);
    refuse = false;
    await engine.apply(state, failure);
    expect(group.status).toBe('failed');
    now += 200;
    expect(wall()).toBe(elapsed);

    const closed = structuredClone(state);
    refuse = true;
    await expect(engine.apply(state, { kind: 'retry', group: group.slug })).rejects.toThrow(
      'terminal write failed',
    );
    expect(state).toEqual(closed);
    expect(wall()).toBe(elapsed);
    expect(effects).toEqual([]);
  } finally {
    engine.halt();
  }
});

describe('accepted single-unit intent and wallet', () => {
  it.each([false, true])(
    'recovers a persisted intent with spawned=%s without guessing after claim',
    (spawned) => {
      const { state, group, scope } = started();
      const store = temporaryStorage();
      try {
        if (spawned) transition(state, { kind: 'unit_spawn_claimed', scope }, 1100);
        store.runs.saveRun(state);
        const recovered = store.runs.loadRun(state.run.id)!;
        transition(recovered, { kind: 'interrupted' }, 1200);
        transition(recovered, { kind: 'retry', group: group.slug }, 1300);
        const effects = dispatch([recovered], 1400);
        expect(effects.some((effect) => effect.kind === 'start_attempt')).toBe(!spawned);
        expect(recovered.groups[0]!.singleUnit!.admissions[0]).toMatchObject({
          revoked: true,
          exited: !spawned,
        });
      } finally {
        store.database.close();
      }
    },
  );
  it('wakes queued work after a skipped writer finally exits, not on elapsed samples', async () => {
    const { state, group, attempt, scope } = started();
    transition(state, { kind: 'unit_spawn_claimed', scope }, 1100);
    transition(state, { kind: 'step_skip', step: 'review', skip: true }, 1150);
    transition(state, { kind: 'step_skip', step: 'code', skip: true }, 1200);
    expect(group.status).toBe('queued');
    expect(dispatch([state], 1300)).toEqual([]);
    const { engine, effects } = engineFor(state);
    try {
      await engine.apply(state, { kind: 'unit_elapsed', scope, elapsedMs: 1000 });
      expect(effects).toEqual([]);
      await engine.apply(state, { kind: 'unit_writer_exited', scope, elapsedMs: 2500 });
      expect(
        effects.some((effect) => effect.kind === 'start_attempt' && effect.seq !== attempt.seq),
      ).toBe(true);
    } finally {
      engine.halt();
    }
  });

  it('holds a skip-to-merge until physical writer exit and wakes exactly once after proof', async () => {
    const { state, group, scope } = started();
    transition(state, { kind: 'unit_spawn_claimed', scope }, 1100);
    transition(state, { kind: 'step_skip', step: 'qa', skip: true }, 1120);
    transition(state, { kind: 'step_skip', step: 'review', skip: true }, 1150);
    const skipped = transition(state, { kind: 'step_skip', step: 'code', skip: true }, 1200);
    expect(group.status).toBe('merging');
    expect(group.mergeInFlight).toBe(false);
    expect(skipped.some((effect) => effect.kind === 'merge')).toBe(false);
    const { engine, effects } = engineFor(state);
    try {
      await engine.apply(state, { kind: 'unit_elapsed', scope, elapsedMs: 1000 });
      expect(effects).toEqual([]);
      await engine.apply(state, { kind: 'unit_writer_exited', scope, elapsedMs: 2500 });
      expect(effects.filter((effect) => effect.kind === 'merge')).toHaveLength(1);
      await engine.apply(state, { kind: 'unit_writer_exited', scope, elapsedMs: 2500 });
      expect(effects.filter((effect) => effect.kind === 'merge')).toHaveLength(1);
    } finally {
      engine.halt();
    }
  });

  it('persists final elapsed with the exit after a failed sample, surviving reload and replay', async () => {
    const { state, group, attempt, scope } = started();
    transition(state, { kind: 'unit_spawn_claimed', scope }, 1100);
    const store = temporaryStorage();
    let rejectWrite = true;
    const { engine } = engineFor(state, () => {
      if (rejectWrite) {
        rejectWrite = false;
        throw new Error('one failed write');
      }
      store.runs.saveRun(state);
    });
    try {
      await expect(
        engine.apply(state, { kind: 'unit_elapsed', scope, elapsedMs: 2500 }),
      ).rejects.toThrow('one failed write');
      expect(group.singleUnit!.spentMs).toBe(0);
      await engine.apply(state, {
        kind: 'attempt_exited',
        group: group.slug,
        seq: attempt.seq,
        exit: {
          writerTreeExited: true,
          writerElapsedMs: 2500,
          sessionId: null,
          usage: null,
          failure: { kind: 'spawn', message: 'test exit' },
          outsideChanges: [],
        },
      });
      const loaded = store.runs.loadRun(state.run.id)!;
      expect(loaded.groups[0]!.singleUnit).toMatchObject({ spentMs: 2500 });
      expect(loaded.groups[0]!.singleUnit!.admissions[0]!.exited).toBe(true);
      transition(loaded, { kind: 'unit_writer_exited', scope, elapsedMs: 2500 }, 4500);
      expect(singleUnitView(loaded.groups[0]!)!.remainingMs).toBe(7500);
    } finally {
      engine.halt();
      store.database.close();
    }
  });
  it.each([
    { ...descriptor, v: 2 },
    { ...descriptor, planRevision: '' },
    { ...descriptor, unitRevision: ' ' },
    { ...descriptor, inputRev: '' },
    { ...descriptor, budgetMs: Infinity },
    { ...descriptor, budgetMs: -1 },
    { ...descriptor, budgetMs: 0.5 },
    { ...descriptor, stepId: 'review' },
  ])('refuses invalid descriptor before dispatch: %j', (value) => {
    expect(() => fixture(value as SingleUnitDescriptor)).toThrow(/singleUnit/);
  });

  it('freezes only explicit input; refresh does not opt in an older run', () => {
    const legacy = fixture(null);
    const enabled = fixture();
    expect(enabled.run.singleUnit).toEqual(descriptor);
    expect(enabled.run.singleUnit).not.toBe(descriptor);
    transition(legacy, { kind: 'variant_set', variant: 'default', config: config(CONFIG) }, 1100);
    dispatch([legacy], 1200);
    expect(legacy.run.singleUnit).toBeNull();
    expect(legacy.groups[0]!.singleUnit).toBeUndefined();
  });

  it('isolates groups with the same step and stores the three independent revisions', () => {
    const state = fixture(descriptor, 2);
    dispatch([state], 1000);
    const [left, right] = state.groups;
    expect(left!.singleUnit).toMatchObject(descriptor);
    expect(right!.singleUnit).toMatchObject(descriptor);
    expect(left!.singleUnit).not.toBe(right!.singleUnit);
    expect(left!.singleUnit!.admissions[0]!.admissionId).not.toBe(
      right!.singleUnit!.admissions[0]!.admissionId,
    );
    expect(() =>
      assertUnitScope(
        state,
        left!,
        left!.attempts.at(-1)!,
        singleUnitScope(state, right!, right!.attempts.at(-1)!),
      ),
    ).toThrow(/stale/);
  });

  it('keeps the creation snapshot immutable in storage and does not synthesize a legacy unit', () => {
    const store = temporaryStorage();
    try {
      const state = fixture();
      store.runs.saveRun(state);
      state.run.singleUnit = { ...descriptor, inputRev: 'replacement' };
      store.runs.saveRun(state);
      expect(store.runs.loadRun(state.run.id)!.run.singleUnit).toEqual(descriptor);
      const legacy = fixture(null);
      legacy.run.id = 'legacy000001';
      store.runs.saveRun(legacy);
      legacy.run.singleUnit = descriptor;
      store.runs.saveRun(legacy);
      expect(store.runs.loadRun(legacy.run.id)!.run.singleUnit).toBeNull();
      expect(store.runs.loadRun(legacy.run.id)!.groups[0]!.singleUnit).toBeUndefined();
    } finally {
      store.database.close();
    }
  });

  it('persists the max watermark atomically, tolerates replay/reload and adds only a new owner delta', () => {
    const { state, group, attempt, scope } = started();
    const store = temporaryStorage();
    try {
      for (const elapsedMs of [1000, 2500, 2500, 1000]) {
        expect(transition(state, { kind: 'unit_elapsed', scope, elapsedMs }, 3000)).toEqual([]);
        store.runs.saveRun(state);
      }
      const loaded = store.runs.loadRun(state.run.id)!;
      expect(singleUnitView(loaded.groups[0]!)).toMatchObject({
        ...descriptor,
        spentMs: 2500,
        remainingMs: 7500,
      });
      transition(loaded, { kind: 'unit_elapsed', scope, elapsedMs: 2500 }, 4000);
      expect(loaded.groups[0]!.singleUnit!.spentMs).toBe(2500);
      transition(state, { kind: 'unit_writer_exited', scope, elapsedMs: 2500 }, 4000);
      const next = { ...attempt, seq: attempt.seq + 1, input: { ...attempt.input } };
      admitUnit(state, group, next);
      group.attempts.push(next);
      const nextScope = singleUnitScope(state, group, next)!;
      transition(state, { kind: 'unit_elapsed', scope: nextScope, elapsedMs: 500 }, 4500);
      transition(state, { kind: 'unit_elapsed', scope, elapsedMs: 2500 }, 4500);
      expect(group.singleUnit!.spentMs).toBe(3000);
      expect(group.singleUnit!.admissions.map((item) => item.elapsedMs)).toEqual([2500, 500]);
    } finally {
      store.database.close();
    }
  });

  it('rejects malformed clocks and wrong identities without changing the wallet', () => {
    const { state, group, scope } = started();
    for (const elapsedMs of [-1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1])
      expect(() => transition(state, { kind: 'unit_elapsed', scope, elapsedMs }, 2000)).toThrow(
        /elapsed/,
      );
    expect(() =>
      transition(
        state,
        { kind: 'unit_elapsed', scope: { ...scope, inputRev: 'old' }, elapsedMs: 2500 },
        2000,
      ),
    ).toThrow(/scope/);
    expect(group.singleUnit!.spentMs).toBe(0);
  });

  it('keeps one owner on replay, refuses a competitor and a second physical spawn', () => {
    const { state, group, attempt, scope } = started();
    admitUnit(state, group, attempt);
    expect(group.singleUnit!.admissions).toHaveLength(1);
    expect(dispatch([state], 1200)).toEqual([]);
    expect(() => admitUnit(state, group, { ...attempt, seq: attempt.seq + 1 })).toThrow(
      /exit is unknown/,
    );
    transition(state, { kind: 'unit_spawn_claimed', scope }, 1300);
    expect(() => transition(state, { kind: 'unit_spawn_claimed', scope }, 1300)).toThrow(
      /already claimed/,
    );
  });

  it('keeps its admission when an unavailable private session requires a fresh pre-spawn generation', () => {
    const { state, group, attempt } = started();
    attempt.resumeSession = 'missing-session';
    attempt.generation = 7;
    group.singleUnit!.admissions[0]!.generation = 7;
    transition(
      state,
      { kind: 'conversation_unavailable', group: group.slug, seq: attempt.seq },
      1200,
    );
    expect(group.singleUnit!.admissions).toHaveLength(1);
    expect(group.singleUnit!.admissions[0]).toMatchObject({
      revoked: false,
      exited: false,
      generation: attempt.seq,
    });
    const scope = singleUnitScope(state, group, attempt)!;
    expect(attempt.input.singleUnit).toEqual(scope);
    expect(() => assertUnitScope(state, group, attempt, scope)).not.toThrow();
    transition(state, { kind: 'unit_spawn_claimed', scope }, 1300);
    expect(group.singleUnit!.admissions[0]!.spawned).toBe(true);
  });

  it('releases an unclaimed intent on recovery, but retains a claimed writer fence', () => {
    const { state, group, attempt, scope } = started();
    transition(state, { kind: 'cancel', group: group.slug, reason: 'stop' }, 1200);
    expect(() => assertUnitScope(state, group, attempt, scope)).toThrow(/revoked/);
    expect(group.singleUnit!.admissions[0]).toMatchObject({ revoked: true, exited: false });
    transition(state, { kind: 'interrupted' }, 1300);
    expect(group.singleUnit!.admissions[0]!.exited).toBe(true);
    transition(state, { kind: 'retry', group: group.slug }, 1350);
    expect(dispatch([state], 1400).some((effect) => effect.kind === 'start_attempt')).toBe(true);
    const claimed = started();
    transition(claimed.state, { kind: 'unit_spawn_claimed', scope: claimed.scope }, 1100);
    transition(claimed.state, { kind: 'interrupted' }, 1300);
    transition(claimed.state, { kind: 'retry', group: claimed.group.slug }, 1400);
    expect(claimed.group.singleUnit!.admissions[0]).toMatchObject({ spawned: true, exited: false });
    expect(dispatch([claimed.state], 1500)).toEqual([]);
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: group.slug,
        seq: attempt.seq,
        exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
      },
      1500,
    );
    expect(group.singleUnit!.admissions[0]!.exited).toBe(true);
  });

  it('C27-T: waits for the writer tree without continuation, across reload and a failed terminal write', async () => {
    const { state, group, attempt, scope } = started();
    const store = temporaryStorage();
    const view = (run: typeof state) => managedStep(run, run.groups[0]!, 'code', null, 4000)!;
    try {
      expect(state.run.implementationContinuation).toBeNull();
      transition(state, { kind: 'unit_spawn_claimed', scope }, 1100);
      expect(view(state).reasonCode).toBeUndefined();
      transition(
        state,
        {
          kind: 'report',
          group: group.slug,
          seq: attempt.seq,
          report: {
            verdict: 'done',
            summary: 'ready',
            feedback: null,
            implementation: {
              files: ['lib.ts'],
              resolutions: [],
              checks: [{ command: 'npm run check', result: 'passed', evidence: 'fixture' }],
            },
          },
        },
        1200,
      );
      expect(
        transition(
          state,
          {
            kind: 'attempt_exited',
            group: group.slug,
            seq: attempt.seq,
            exit: {
              writerTreeExited: false,
              writerElapsedMs: 2500,
              sessionId: null,
              usage: null,
              failure: null,
              outsideChanges: [],
            },
          },
          3500,
        ),
      ).toEqual([]);
      expect(attempt.status).toBe('running');
      expect(group.singleUnit!.admissions[0]!.pendingExit).toBeDefined();
      expect(group.singleUnit!.spentMs).toBe(2500);
      expect(view(state)).toMatchObject({ status: 'running', reasonCode: 'awaiting-writer-exit' });
      store.runs.saveRun(state);
      const loaded = store.runs.loadRun(state.run.id)!;
      expect(view(loaded).reasonCode).toBe('awaiting-writer-exit');
      let failed = false;
      const terminal = engineFor(loaded, () => {
        if (!failed) {
          failed = true;
          throw new Error('terminal write failed');
        }
      });
      try {
        await expect(
          terminal.engine.apply(loaded, { kind: 'unit_writer_exited', scope, elapsedMs: 3000 }),
        ).rejects.toThrow('terminal write failed');
        expect(loaded.groups[0]!.attempts.at(-1)!.status).toBe('running');
        expect(loaded.groups[0]!.singleUnit!.admissions[0]!.pendingExit).toBeDefined();
        expect(view(loaded).reasonCode).toBe('awaiting-writer-exit');
        expect(terminal.effects).toEqual([]);
        await terminal.engine.apply(loaded, { kind: 'unit_writer_exited', scope, elapsedMs: 3000 });
        expect(terminal.effects.some((effect) => effect.kind === 'commit')).toBe(true);
      } finally {
        terminal.engine.halt();
      }
      expect(loaded.groups[0]!.attempts.at(-1)!.status).toBe('finished');
      expect(loaded.groups[0]!.singleUnit!.spentMs).toBe(3000);
      expect(loaded.groups[0]!.singleUnit!.admissions[0]!.runtimeExited).toBeUndefined();
      expect(view(loaded).reasonCode).toBeUndefined();
      expect(
        transition(loaded, { kind: 'unit_writer_exited', scope, elapsedMs: 3000 }, 4100),
      ).toEqual([]);
    } finally {
      store.database.close();
    }
  });

  it.each(['cli-first', 'tree-first'] as const)(
    'P9-33: timeout then ordinary Retry waits for tree proof (%s)',
    (order) => {
      const { state, group, attempt, scope } = started();
      const view = () => managedStep(state, group, 'code', null, 4000)!;
      transition(state, { kind: 'unit_spawn_claimed', scope }, 1100);
      transition(state, { kind: 'timed_out', group: group.slug, seq: attempt.seq }, 1200);
      expect(group.status).toBe('failed');
      transition(state, { kind: 'retry', group: group.slug }, 1300);
      expect(view()).toMatchObject({ status: 'queued', reasonCode: 'awaiting-writer-exit' });
      expect(dispatch([state], 1400)).toEqual([]);
      const cli = () =>
        transition(
          state,
          {
            kind: 'attempt_exited',
            group: group.slug,
            seq: attempt.seq,
            exit: {
              writerTreeExited: false,
              sessionId: null,
              usage: null,
              failure: null,
              outsideChanges: [],
            },
          },
          1600,
        );
      if (order === 'cli-first') {
        cli();
        expect(view().reasonCode).toBe('awaiting-writer-exit');
        expect(dispatch([state], 1700)).toEqual([]);
      }
      transition(state, { kind: 'unit_writer_exited', scope, elapsedMs: 600 }, 1800);
      expect(view().reasonCode).toBeUndefined();
      expect(group.singleUnit!.admissions[0]!.runtimeExited).toBeUndefined();
      expect(dispatch([state], 1900)).toHaveLength(1);
      const replacement = group.attempts.at(-1)!;
      expect(replacement.seq).toBeGreaterThan(attempt.seq);
      if (order === 'tree-first') cli();
      expect(replacement.status).toBe('running');
    },
  );

  it('does not confuse CLI exit with exit of its live or unknown descendants', () => {
    const { state, group, attempt, scope } = started();
    transition(state, { kind: 'unit_spawn_claimed', scope }, 1100);
    transition(state, { kind: 'cancel', group: group.slug, reason: 'stop' }, 1200);
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: group.slug,
        seq: attempt.seq,
        exit: {
          writerTreeExited: false,
          sessionId: null,
          usage: null,
          failure: null,
          outsideChanges: [],
        },
      },
      1300,
    );
    group.status = 'queued';
    group.pending = {
      stepIndex: attempt.stepIndex,
      feedback: null,
      humanAnswer: null,
      resume: false,
    };
    expect(group.singleUnit!.admissions[0]!.exited).toBe(false);
    expect(dispatch([state], 1400)).toEqual([]);
    expect(() => assertUnitScope(state, group, attempt, scope)).toThrow(/revoked/);
  });
});
