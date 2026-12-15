import { expect, it } from 'vitest';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { decideImplementationProgress as decide } from '../../../src/feature/runs/machine/observations/decision.ts';
import { currentVerificationScope } from '../../../src/feature/runs/types/verification/scope/current.ts';
import type { Attempt, RunState } from '../../../src/feature/runs/types/index.ts';
import { observation } from './verification/helpers.ts';
import {
  atReview,
  code,
  finding,
  group,
  review,
  revision,
  runningAttempt,
  step,
} from './review/helpers.ts';

function assign(state: RunState, owners: Attempt[]) {
  const first = owners[0]!;
  const descriptor = {
    v: 1 as const,
    stepId: first.stepId,
    unitId: 'ui',
    planRevision: 'p1',
    unitRevision: 'u1',
    inputRev: 'i1',
    budgetMs: 10000,
  };
  state.run.singleUnit = descriptor;
  state.run.continuationEnvelope = { version: 1 };
  state.run.implementationContinuation = {
    v: 1,
    automatic: false,
    attemptTimeoutMs: 2000,
    maxContinuations: 3,
    minAttemptMs: 100,
    unitWallMs: 10000,
    unitTokens: 10000,
    stepWallMs: 30000,
    stepAgentMs: 30000,
    stepTokens: 30000,
  };
  group(state).singleUnit = {
    ...descriptor,
    spentMs: 0,
    admissions: owners.map((a) => ({
      admissionId: `adm${a.seq}`,
      attemptSeq: a.seq,
      generation: a.generation,
      elapsedMs: 0,
      revoked: false,
      exited: a.status === 'finished',
      spawned: true,
    })),
  };
  state.run.progressObservations = { v: 1 };
  state.run.implementationProgress = { v: 1, mode: 'observe' };
}

function fixture() {
  const state = atReview();
  review(state, [finding()]);
  step(state);
  const attempt = runningAttempt(state);
  const g = group(state);
  assign(state, [attempt]);
  const template = observation();
  attempt.input.review!.verification = template.attempt.input.review!.verification;
  const checks = attempt.input.review!.verification!.checks;
  checks.push({ ...checks[0]!, id: 'other' });
  let clock = 2000;
  let ordinal = 0;
  const record = (
    outcome: string,
    digest = 'checked-inputs',
    elapsed = 5,
    checkId = 'gate',
    whileRunning?: () => void,
  ) => {
    const i = ++ordinal;
    const start = {
      ...template.start,
      ...currentVerificationScope(state, g, attempt),
      checkId,
      id: `r${i}`,
      logRef: `log${i}`,
      startedAt: ++clock,
      before: { ...template.start.before, digest },
      provenance: { channel: 'daemon' as const, invocationId: `i${i}`, eventId: `s${i}` },
    };
    transition(state, { kind: 'verification_started', start }, clock);
    whileRunning?.();
    clock += elapsed;
    const completion = {
      ...template.completion,
      after:
        outcome === 'unstable' ? { ...start.before, digest: 'changed-during-check' } : start.before,
      logRef: start.logRef,
      eventId: `e${i}`,
      endedAt: clock,
      exitCode: outcome === 'pass' ? 0 : 1,
      ...(['a', 'b'].includes(outcome)
        ? { failureFingerprint: { parser: 1 as const, digest: outcome.repeat(64) } }
        : {}),
    };
    const event = {
      kind: 'verification_finished' as const,
      id: start.id,
      scope: start,
      completion,
    };
    transition(state, event, clock);
    const result = decide(state, g, attempt, start.id);
    transition(state, event, ++clock);
    expect(decide(state, g, attempt, start.id)).toEqual(result);
    return result!;
  };
  return { state, g, attempt, record };
}

it('a delayed failure cannot roll back a newer pass or count an unfinished invocation', () => {
  const f = fixture();
  f.record('a');
  f.record('a');
  const delayed = f.record('a', 'checked-inputs', 5, 'gate', () => {
    expect(f.state.verificationReceipts?.[2]?.status).toBe('running');
    expect(f.record('pass').class).toBe('progress');
  });
  expect(delayed).toMatchObject({ class: 'progress', refs: ['receipt:3'] });
  expect(f.attempt.progressDecision).toMatchObject(delayed);
  expect(f.record('a').class).toBe('unknown');
});

it('uses distinct canonical exits, not observations or replay, and deduplicates a sustained episode', () => {
  const replay = () => {
    const f = fixture();
    expect(f.record('a').class).toBe('unknown');
    f.attempt.input.checkpoint = { seq: 1, text: 'We changed unrelated files.' };
    expect(f.record('a').class).toBe('unknown');
    const repeated = f.record('a');
    expect(repeated).toMatchObject({
      class: 'repeated-error',
      action: 'recovery',
      refs: ['receipt:0', 'receipt:1', 'receipt:2'],
      reason: expect.stringContaining('fixture prerequisites'),
    });
    expect(f.record('a')).toEqual(repeated);
    return repeated;
  };
  expect(replay()).toEqual(replay());
});

it('starts a new series after cause, outcome, input or plan changes; loss never proves a repeat', () => {
  const f = fixture();
  f.record('a');
  expect(f.record('b').reason).toContain('cause changed');
  expect(f.record('pass', 'checked-inputs', 1_800_000).class).toBe('progress');
  expect(f.record('b').refs).toEqual(['receipt:3']);
  expect(f.record('unknown').reason).toContain('without a known cause');
  expect(f.record('b').refs).toEqual(['receipt:5']);
  expect(f.record('b', 'different').reason).toContain('inputs changed');
  f.g.singleUnit!.planRevision = 'p2';
  expect(f.record('b', 'different').refs).toEqual(['receipt:7']);
  expect(decide(f.state, f.g, f.attempt, 'r7')).toBeNull();
  expect(f.record('unstable').reason).toContain('stable check outcome');
  expect(f.record('b', 'different').refs).toEqual(['receipt:9']);
});

it('preserves the unresolved check across an unrelated pass, then resolves only on its own proof', () => {
  const f = fixture();
  f.record('a');
  f.record('a');
  const stall = f.record('a');
  const otherPass = () => f.record('pass', 'unrelated-check-input', 5, 'other');
  expect(otherPass()).toEqual(stall);
  expect(f.attempt.progressDecision).toMatchObject({ ...stall, disposition: 'observed' });
  const changed = f.record('b');
  expect(changed.class).toBe('unknown');
  expect(otherPass()).toEqual(changed);
  const incomplete = f.record('unstable');
  expect(incomplete.class).toBe('unknown');
  expect(otherPass()).toEqual(incomplete);
  expect(f.record('pass')).toMatchObject({ class: 'progress', refs: ['receipt:8'] });
  expect(f.attempt.progressDecision?.class).toBe('progress');
});

it.each(['invocation', 'exit'] as const)(
  'requires independent %s identities in durable evidence',
  (identity) => {
    const f = fixture();
    f.record('a');
    f.record('a');
    f.record('a');
    const [first, second] = f.state.verificationReceipts!;
    // Damaged/legacy evidence: distinct receipt rows alone are not proof of two executions.
    if (identity === 'invocation') second!.provenance.invocationId = first!.provenance.invocationId;
    else second!.completion!.eventId = first!.completion!.eventId;
    expect(decide(f.state, f.g, f.attempt, 'r3')).toMatchObject({
      class: 'unknown',
      refs: ['receipt:0', 'receipt:2'],
    });
  },
);

it('distinguishes silence, UI reads, uncommitted activity, coverage loss and confirmed infrastructure outcomes', () => {
  const { state, g, attempt } = fixture();
  const read = () => decide(state, g, attempt);
  expect(read()?.class).toBe('unknown');
  for (const [i, kind] of (['read', 'read', 'diff_bytes', 'input_tokens'] as const).entries()) {
    transition(
      state,
      {
        kind: 'attempt_observation',
        group: g.slug,
        seq: attempt.seq,
        stamp: {
          epoch: 'e',
          at: i * 1_800_000,
          fact: {
            v: 1,
            source: kind === 'diff_bytes' ? 'daemon' : 'opencode',
            parser: 1,
            ordinal: i + 1,
            kind,
            boundary: 'point',
            ...(kind !== 'read' ? { value: 20 } : {}),
          },
        },
      },
      2000,
    );
  }
  expect(attempt.observations?.activity.read).toBe(2);
  expect(read()).toMatchObject({
    class: 'unknown',
    action: 'diagnose',
    reason: expect.stringContaining('coverage is partial'),
  });
  for (const reason of [
    { kind: 'network' as const, problem: 'private URL' },
    { kind: 'usage_limit' as const, resetsAt: null },
  ]) {
    attempt.reason = reason;
    expect(read()).toMatchObject({
      class: 'infra',
      action: 'normal_failure_path',
      reason: expect.stringContaining(reason.kind),
    });
    expect(JSON.stringify(read())).not.toContain('private URL');
  }
  state.run.implementationProgress = { v: 1, mode: 'off' };
  expect(read()).toBeNull();
});

it('closing one accepted finding preserves an independent series for the still-open finding', () => {
  const state = atReview();
  const both = [finding('A'), finding('B')];
  review(state, both);
  revision(state, both);
  step(state);
  code(state);
  step(state);
  const reviewer = runningAttempt(state);
  review(state, [finding('B')], ['A']);
  const g = group(state);
  assign(
    state,
    g.attempts.filter((a) => a.input.review?.role === 'implementation'),
  );
  const result = decide(state, g, reviewer);
  expect(result).toMatchObject({
    class: 'repeated-error',
    reason: expect.stringContaining('Finding B'),
  });
  expect(result?.refs).toEqual(
    g.attempts.filter((a) => a.stepId === reviewer.stepId).map((a) => `attempt:${a.seq}`),
  );
  const oldest = g.attempts.find((a) => a.input.review?.role === 'implementation')!;
  oldest.report!.handoff = 'committing';
  expect(decide(state, g, reviewer)?.class).toBe('progress');
});
