import { dispatch, transition } from '../../../../src/feature/runs/machine/index.ts';
import { singleUnitScope, type RunState } from '../../../../src/feature/runs/types/index.ts';
import type { ImplementationContinuation } from '../../../../src/feature/runs/types/unit/continuation.ts';
import { finish, group, run, runningAttempt, step } from '../helpers.ts';
import { CONFIG } from '../review/helpers.ts';

export const policy: ImplementationContinuation = {
  v: 1,
  automatic: true,
  attemptTimeoutMs: 2000,
  maxContinuations: 1,
  minAttemptMs: 1000,
  unitWallMs: 20000,
  unitTokens: 10000,
  stepWallMs: 30000,
  stepAgentMs: 8000,
  stepTokens: 20000,
};

export function fixture(
  patch: Partial<ImplementationContinuation> = {},
  spawned = true,
  budgetMs = 5000,
) {
  const state = run(1, { configText: CONFIG });
  step(state);
  finish(state, 'done');
  state.run.singleUnit = {
    v: 1,
    stepId: 'code',
    unitId: 'parser',
    planRevision: 'p7',
    unitRevision: 'u3',
    inputRev: 'i9',
    budgetMs,
  };
  state.run.implementationContinuation = { ...policy, ...patch };
  state.run.continuationEnvelope = { version: 1 };
  dispatch([state], 3000);
  const attempt = runningAttempt(state);
  const scope = singleUnitScope(state, group(state), attempt)!;
  if (spawned) transition(state, { kind: 'unit_spawn_claimed', scope }, 3000);
  transition(
    state,
    { kind: 'attempt_session', group: 'group-1', seq: attempt.seq, sessionId: 'session-1' },
    3001,
  );
  return { state, attempt, scope, group: group(state) };
}

export function timeout(state: RunState, now = 5000) {
  const attempt = group(state).attempts.at(-1)!;
  return transition(state, { kind: 'timed_out', group: 'group-1', seq: attempt.seq }, now);
}

export function cliExit(state: RunState, tokens: number | null = 100, now = 5001) {
  const attempt = group(state).attempts.at(-1)!;
  return transition(
    state,
    {
      kind: 'attempt_exited',
      group: 'group-1',
      seq: attempt.seq,
      exit: {
        sessionId: 'session-1',
        usage: tokens === null ? null : { inputTokens: tokens, outputTokens: 0 },
        failure: null,
        outsideChanges: [],
        writerElapsedMs: 2000,
      },
    },
    now,
  );
}

export function proof(state: RunState, now = 5002) {
  const attempt = group(state).attempts.at(-1)!;
  const scope = singleUnitScope(state, group(state), attempt)!;
  return transition(state, { kind: 'unit_writer_exited', scope, elapsedMs: 2000 }, now);
}
