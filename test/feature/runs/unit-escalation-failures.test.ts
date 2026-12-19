import { describe, expect, it } from 'vitest';
import { dispatch, transition } from '../../../src/feature/runs/machine/index.ts';
import { managedStep } from '../../../src/feature/runs/services/verification/operator/step.ts';
import {
  limitHolds,
  networkRetryAt,
  type FailReason,
  type RunState,
} from '../../../src/feature/runs/types/index.ts';
import { captureUnitEscalation } from '../../../src/feature/runs/types/unit/escalation.ts';
import { observationsView } from '../../../src/presentation/ipc/views/observations/attempt.ts';
import { temporaryStorage } from '../storage.ts';
import { group, run, runningAttempt, step } from './helpers.ts';
import { failures, setup } from './progress-recovery-helpers.ts';

function startRepair(pin?: string, configure?: (state: RunState) => string[] | void) {
  const state = setup('enforce');
  const candidates = configure?.(state) ?? ['strong'];
  state.run.unitEscalation = captureUnitEscalation(
    { v: 1, candidates, maxPerUnit: 1, maxPerStep: 1, returnPolicy: 'after_repair' },
    state.run.config,
    state.run.pipeline,
    'code',
    true,
  );
  if (pin) state.run.provider = pin;
  const source = runningAttempt(state);
  const { scope } = failures(state);
  transition(
    state,
    {
      kind: 'attempt_exited',
      group: scope.groupId,
      seq: scope.attemptSeq,
      exit: {
        sessionId: null,
        usage: { inputTokens: 4, outputTokens: 1 },
        outsideChanges: [],
        failure: null,
        writerTreeExited: true,
      },
    },
    1900,
  );
  return { state, source, g: group(state), scope };
}

function startedRepair(pin?: string) {
  const f = startRepair(pin);
  return { ...f, effects: step(f.state, 1920) };
}

function providers(state: RunState, chained: boolean) {
  const config = state.run.config;
  config.providers = ['openai', 'zai'].map((slug) => ({
    slug,
    name: slug,
    level: 'project',
    enabled: true,
    models: {},
    access: [{ kind: 'cli', enabled: true, models: {}, runtime: 'opencode' }],
  }));
  if (!chained) return;
  config.chains = ['base', 'repair'].map((slug) => ({
    slug,
    name: slug,
    level: 'project',
    mode: 'on_error',
    enabled: true,
    runtimes: config.providers.map((provider) => ({
      runtime: 'opencode',
      provider: provider.slug,
      model: `${provider.slug}/${slug}`,
      enabled: true,
    })),
  }));
  config.specialists.find((s) => s.slug === 'coder')!.runtimeChain = 'base';
  config.specialists.find((s) => s.slug === 'strong')!.runtimeChain = 'repair';
  config.chains[0]!.runtimes.reverse(); // Base Zai and repair OpenAI collide at chainIndex 0.
}

function otherRunHold(resetsAt: number) {
  const other = run(1, { id: 'other' });
  step(other);
  Object.assign(runningAttempt(other), {
    provider: 'openai',
    status: 'failed',
    reason: { kind: 'usage_limit', resetsAt },
  });
  group(other).status = 'failed';
  return other;
}

function candidateSequence(state: RunState, chained: boolean) {
  providers(state, chained);
  const { config } = state.run;
  const strong = config.specialists.find((s) => s.slug === 'strong')!;
  if (chained) config.chains.find((c) => c.slug === 'repair')!.runtimes.pop();
  config.specialists.push({ ...strong, slug: 'next', runtimeChain: null, model: 'zai/strong' });
  return ['strong', 'next'];
}

describe('bounded repair terminal routes', () => {
  it('records the unavailable initial pin before issuing an attempt', () => {
    const { g, source, effects } = startedRepair('zai');
    expect(effects).toEqual([]);
    expect(source.progressDecision?.budget?.reason).toContain('zai');
    expect(g.singleUnit?.admissions).toHaveLength(1);
  });

  it.each([
    [false, { kind: 'runtime_disabled', runtime: 'opencode' }, 'runtime disabled: opencode'],
    [
      false,
      { kind: 'spawn', message: 'Repair profile no longer permits the required tools' },
      'Repair profile no longer permits the required tools',
    ],
    [
      false,
      { kind: 'provider_missing', provider: 'zai', chain: 'strong' },
      'no enabled item of provider `zai`',
    ],
    [true, { kind: 'network', problem: 'connection lost' }, 'network: connection lost'],
    [true, { kind: 'usage_limit', resetsAt: 160000 }, 'usage limit, resets'],
  ] satisfies [boolean, FailReason, string][])(
    'preserves failure %# and its scheduler hold',
    (claimed, failure, detail) => {
      const { state, source, g, effects } = startedRepair();
      expect(effects).toHaveLength(1);
      const target = runningAttempt(state);
      if (claimed)
        transition(state, { kind: 'unit_spawn_claimed', scope: target.input.singleUnit! }, 1921);
      transition(
        state,
        {
          kind: 'attempt_exited',
          group: g.slug,
          seq: target.seq,
          exit: {
            sessionId: null,
            usage: claimed ? { inputTokens: 3, outputTokens: 1 } : null,
            outsideChanges: [],
            failure,
            writerTreeExited: true,
          },
        },
        2000,
      );
      expect(source.progressDecision?.budget?.reason).toContain(detail);
      expect(target.reason).toEqual(failure);
      expect(g.question).toContain(detail);
      expect(g.humanOnly).toBe('request');
      if (failure.kind === 'network') expect(networkRetryAt(g)).toBeGreaterThan(2000);
      if (failure.kind === 'usage_limit')
        expect(
          limitHolds([state], 2001).get(
            target.provider ? `provider:${target.provider}` : target.runtime,
          ),
        ).toBe(failure.resetsAt);
      expect(step(state, 2001)).toEqual([]);
      expect(g.singleUnit?.admissions).toHaveLength(2);
    },
  );

  it('C31-F: projects an escalation exit code as a diagnostic and keeps the actual failed attempt', () => {
    const { state, source, g, effects } = startedRepair();
    expect(effects).toHaveLength(1);
    const target = runningAttempt(state);
    const scope = target.input.singleUnit!;
    transition(state, { kind: 'unit_spawn_claimed', scope }, 1921);
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: g.slug,
        seq: target.seq,
        exit: {
          sessionId: null,
          usage: { inputTokens: 3, outputTokens: 1 },
          outsideChanges: [],
          failure: { kind: 'exit_code', code: 7 },
          writerTreeExited: true,
        },
      },
      2000,
    );
    const live = managedStep(state, g, 'code', source.seq, 2100)!;
    expect(live).toMatchObject({
      status: 'needs_human',
      reason: 'Implementation continuation stopped: exit code 7. Budget is not reset by retry.',
      previousFailure: { seq: target.seq, reason: 'exit code 7' },
    });
    expect(live).not.toHaveProperty('reasonCode');
    const historical = managedStep(state, g, 'code', target.seq, 2100, true)!;
    expect(historical).toMatchObject({ historical: true, status: 'failed', reason: 'exit code 7' });
    expect(historical).not.toHaveProperty('previousFailure');
  });

  it.each(['paused', 'frozen'] as const)(
    'revokes an active repair on %s without queuing a replacement',
    (hold) => {
      const { state, g, source } = startedRepair();
      const target = runningAttempt(state);
      transition(state, { kind: 'unit_spawn_claimed', scope: target.input.singleUnit! }, 1921);
      expect(transition(state, { kind: 'hold', hold }, 1922)).toContainEqual({
        kind: 'stop_attempt',
        run: state.run.id,
        group: g.slug,
        seq: target.seq,
      });
      expect(source.progressDecision?.disposition).toBe('suppressed');
      transition(state, { kind: 'hold', hold: null }, 1923);
      expect(step(state, 1924)).toEqual([]);
      expect(g.singleUnit?.admissions.at(-1)).toMatchObject({ revoked: true, exited: false });
    },
  );

  it.each([undefined, 'openai'] as const)(
    'chooses once under other-run usage holds (pin %s)',
    (pin) => {
      const { state, g, source } = startRepair(pin, (state) => providers(state, true));
      const other = otherRunHold(2100);
      expect(source.progressDecision?.escalation?.route).toBeUndefined();
      expect(dispatch([state, other], 1920, undefined, undefined, new Set([state.run.id]))).toEqual(
        [],
      );
      const expectedProvider = pin ?? 'zai';
      expect(source.progressDecision?.escalation?.route).toMatchObject({
        provider: expectedProvider,
      });
      expect(g.singleUnit?.admissions).toHaveLength(1);
      if (pin) expect(dispatch([state, other], 1930)).toEqual([]);
      expect(dispatch([state, other], 2150)).toHaveLength(1);
      expect(runningAttempt(state)).toMatchObject({
        specialist: 'strong',
        provider: expectedProvider,
      });
      expect(runningAttempt(state).chainIndex).toBe(pin ? 0 : 1);
      expect(dispatch([state, other], 2151)).toEqual([]);
      expect(g.singleUnit?.admissions.filter((a) => a.escalation)).toHaveLength(1);
    },
  );

  it.each([
    { chained: false, held: true, specialist: 'next', provider: 'zai', index: 1 },
    { chained: true, held: true, specialist: 'next', provider: 'zai', index: 1 },
    { chained: false, held: false, specialist: 'strong', provider: 'openai', index: 0 },
  ])('checks usage holds across the entire specialist sequence (%j)', (p) => {
    const { state, g, source } = startRepair(undefined, (s) => candidateSequence(s, p.chained));
    // If the first route is held, its reset is well beyond the unit's remaining wall time.
    const states = p.held ? [state, otherRunHold(100_000)] : [state];
    expect(source.progressDecision?.escalation?.route).toBeUndefined();
    const seq = source.seq + 1;
    expect(dispatch(states, 1920)).toEqual([
      { kind: 'start_attempt', run: state.run.id, group: g.slug, seq },
    ]);
    const actual = runningAttempt(state);
    expect(actual).toMatchObject({ seq, specialist: p.specialist, provider: p.provider });
    expect(source.progressDecision?.escalation).toMatchObject({
      candidateIndex: p.index,
      route: { provider: p.provider },
    });
    expect(dispatch(states, 1921)).toEqual([]);
    expect(g.singleUnit?.admissions.filter((a) => a.escalation)).toHaveLength(1);
    expect(g.attempts.filter((a) => a.input.review?.progressRecovery)).toEqual([actual]);
  });

  it.each(['pinned', 'fixed', 'held-only'] as const)(
    'keeps the %s route waiting without a second reservation',
    (mode) => {
      const { state, g, source } = startRepair(mode === 'pinned' ? 'openai' : undefined, (s) => {
        const sequence = candidateSequence(s, false);
        return mode === 'held-only' ? sequence.slice(0, 1) : sequence;
      });
      if (mode === 'fixed') {
        expect(dispatch([state], 1920, undefined, undefined, new Set([state.run.id]))).toEqual([]);
        expect(source.progressDecision?.escalation?.route?.provider).toBe('openai');
      }
      const states = [state, otherRunHold(2100)];
      expect(dispatch(states, 1930)).toEqual([]);
      expect(g.status).toBe('queued');
      expect(g.singleUnit?.admissions.filter((a) => a.escalation)).toEqual([]);
      expect(source.progressDecision?.escalation?.route?.provider).toBe('openai');
      expect(dispatch(states, 2100)).toHaveLength(1);
      expect(runningAttempt(state)).toMatchObject({ specialist: 'strong', provider: 'openai' });
      expect(dispatch(states, 2101)).toEqual([]);
    },
  );

  it('ignores stale preparation expiry and revokes only the exact current reserve', () => {
    const { state, g, source, scope } = startRepair();
    expect(step(state, 1920)).toHaveLength(1);
    const target = runningAttempt(state).input.singleUnit!;
    const reserve = structuredClone(g.singleUnit?.admissions.at(-1));
    for (const stale of [
      scope,
      { ...target, generation: source.generation },
      { ...target, admissionId: scope.admissionId },
    ]) {
      expect(transition(state, { kind: 'unit_prepare_expired', scope: stale }, 3500)).toEqual([]);
      expect(g.singleUnit?.admissions.at(-1)).toEqual(reserve);
      expect(source.progressDecision?.disposition).toBe('recovery');
    }
    transition(state, { kind: 'unit_prepare_expired', scope: target }, 3501);
    expect(g.singleUnit?.admissions.at(-1)).toMatchObject({
      revoked: true,
      exited: true,
      spawned: false,
    });
    expect(observationsView(state, g.slug, source.seq).escalation).toMatchObject({
      reason: 'attempt_timeout',
      actualModel: null,
    });
    expect(() => transition(state, { kind: 'unit_spawn_claimed', scope: target }, 3502)).toThrow(
      /stale/,
    );
  });

  it.each([false, true])(
    'pins against the effective repair until tree exit (uses chain: %s)',
    (chained) => {
      const { state, g } = startRepair(undefined, (state) => providers(state, chained));
      expect(step(state, 1920)).toHaveLength(1);
      const target = runningAttempt(state);
      const pin = (provider: string | null) =>
        transition(state, { kind: 'provider_set', provider }, 1921);
      expect(target.provider).toBe('openai');
      expect(target.chainIndex).toBe(chained ? 0 : undefined);
      expect(() => pin('zai')).toThrow(/while a unit escalation/);
      expect(pin('openai')).toEqual([]);
      expect(pin(null)).toEqual([]);
      const scope = target.input.singleUnit!;
      transition(state, { kind: 'unit_spawn_claimed', scope }, 1922);
      transition(state, { kind: 'timed_out', group: g.slug, seq: target.seq }, 1923);
      transition(
        state,
        {
          kind: 'attempt_exited',
          group: g.slug,
          seq: target.seq,
          exit: {
            sessionId: null,
            usage: null,
            failure: null,
            outsideChanges: [],
            writerTreeExited: false,
          },
        },
        1924,
      );
      expect(() => pin('zai')).toThrow(/while a unit escalation/);
      transition(state, { kind: 'unit_writer_exited', scope, elapsedMs: 2 }, 1925);
      expect(pin('zai')).toEqual([]);
      expect(state.run.provider).toBe('zai');
      expect(step(state, 1926)).toEqual([]);
    },
  );

  it('projects a repair session conflict on the original decision under both SQLite views', () => {
    const { state, g, source } = startRepair();
    expect(step(state, 1920)).toHaveLength(1);
    const target = runningAttempt(state);
    const scope = target.input.singleUnit!;
    transition(state, { kind: 'unit_spawn_claimed', scope }, 1921);
    const identify = (sessionId: string, now: number) =>
      transition(
        state,
        { kind: 'attempt_session', group: g.slug, seq: target.seq, sessionId },
        now,
      );
    identify('first', 1922);
    expect(identify('other', 1923)).toContainEqual({
      kind: 'stop_attempt',
      run: state.run.id,
      group: g.slug,
      seq: target.seq,
    });
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: g.slug,
        seq: target.seq,
        exit: {
          sessionId: 'other',
          usage: { inputTokens: 4, outputTokens: 2 },
          failure: null,
          outsideChanges: [],
          writerTreeExited: true,
        },
      },
      1924,
    );
    const db = temporaryStorage();
    try {
      db.runs.saveRun(state);
      const loaded = db.runs.loadRun(state.run.id)!;
      const read = (seq: number) => observationsView(loaded, g.slug, seq);
      expect(read(source.seq).decision).toMatchObject({
        id: source.progressDecision!.id,
        disposition: 'human_only',
        budget: { reason: 'session_mismatch' },
      });
      expect(read(target.seq).decision).toEqual(read(source.seq).decision);
      expect(read(target.seq).escalation).toEqual(read(source.seq).escalation);
      expect(read(target.seq).escalation?.reason).toBe('session_mismatch');
      expect(step(loaded, 1925)).toEqual([]);
    } finally {
      db.database.close();
    }
  });
});
