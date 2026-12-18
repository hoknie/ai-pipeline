import { describe, expect, it } from 'vitest';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { captureUnitEscalation } from '../../../src/feature/runs/types/unit/escalation.ts';
import { observationsView } from '../../../src/presentation/ipc/views/observations/attempt.ts';
import { temporaryStorage } from '../storage.ts';
import { group, runningAttempt, step } from './helpers.ts';
import { failures, setup } from './progress-recovery-helpers.ts';
import { completeCurrent, started, input } from './unit-plan.helpers.ts';

function start(maxPerUnit = 1, maxPerStep = 1) {
  const state = setup('enforce');
  state.run.unitEscalation = captureUnitEscalation(
    { v: 1, candidates: ['strong'], maxPerUnit, maxPerStep, returnPolicy: 'after_repair' },
    state.run.config,
    state.run.pipeline,
    'code',
    true,
  );
  const { scope } = failures(state);
  return { state, scope };
}

describe('bounded implementation repair', () => {
  it.each(['none', 'cli', 'tree'] as const)(
    'requires durable source tree proof after reload (%s exit)',
    (proof) => {
      const db = temporaryStorage();
      try {
        let { state, scope } = start();
        if (proof !== 'none')
          transition(
            state,
            {
              kind: 'attempt_exited',
              group: scope.groupId,
              seq: scope.attemptSeq,
              exit: {
                sessionId: null,
                usage: { inputTokens: 5, outputTokens: 1 },
                failure: null,
                outsideChanges: [],
                writerTreeExited: proof === 'tree',
                writerElapsedMs: 5,
              },
            },
            1720,
          );
        for (const now of [1800, 3500]) {
          db.runs.saveRun(state);
          state = db.runs.loadRun(state.run.id)!;
          expect(transition(state, { kind: 'interrupted' }, now)).toEqual([]);
          expect(group(state).singleUnit?.admissions).toHaveLength(1);
          const read = observationsView(state, scope.groupId, scope.attemptSeq);
          if (proof === 'tree') {
            expect(group(state).singleUnit?.admissions[0]).toMatchObject({
              revoked: true,
              exited: true,
              runtimeExited: true,
            });
            expect(read.decision?.disposition).toBe('awaiting_exit');
          } else {
            expect(step(state, now)).toEqual([]);
            expect(group(state)).toMatchObject({ status: 'needs_human', humanOnly: 'request' });
            expect(group(state).singleUnit?.admissions[0]).toMatchObject({
              revoked: true,
              exited: false,
            });
            expect(read.escalation).toMatchObject({
              reason: 'source_exit_unknown',
              budgetDelta: { attempts: 0, tokens: 0 },
            });
          }
        }
        if (proof === 'tree') {
          expect(step(state, 3501)).toHaveLength(1);
          expect(runningAttempt(state).specialist).toBe('strong');
        }
      } finally {
        db.database.close();
      }
    },
  );

  it.each([
    ['stop', ['outside.ts'], false],
    ['stop', [], true],
    ['warn', ['outside.ts'], true],
  ] as const)('honors outside changes at proof (%s, %j)', (mode, paths, allow) => {
    const { state, scope } = start();
    state.run.config.outsideChanges = mode;
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: scope.groupId,
        seq: scope.attemptSeq,
        exit: {
          sessionId: null,
          usage: { inputTokens: 2, outputTokens: 1 },
          failure: null,
          outsideChanges: [],
          writerTreeExited: false,
        },
      },
      1800,
    );
    expect(step(state, 1801)).toEqual([]);
    transition(
      state,
      {
        kind: 'unit_writer_exited',
        scope,
        elapsedMs: 10,
        outside: { outsideChanges: [...paths], outsideChangesUnknown: false },
      },
      1802,
    );
    expect(step(state, 1803)).toHaveLength(allow ? 1 : 0);
    if (!allow) {
      expect(group(state)).toMatchObject({
        status: 'needs_human',
        humanOnly: 'request',
        question: expect.stringContaining('outside.ts'),
      });
      expect(observationsView(state, scope.groupId, scope.attemptSeq).escalation).toMatchObject({
        reason: 'outside_changes',
        budgetDelta: { attempts: 0 },
      });
      expect(group(state).singleUnit?.admissions).toHaveLength(1);
    } else expect(runningAttempt(state).specialist).toBe('strong');
  });
  it('acks the repaired unit once; reloading and replaying the ack dispatch the base writer for the next unit', () => {
    const db = temporaryStorage();
    try {
      const f = started(
        input({
          groups: [{ title: 'Group 1', task: 'Implement parts' }],
          progressObservations: { v: 1 },
          implementationProgress: { v: 1, mode: 'enforce' },
          unitEscalation: {
            v: 1,
            candidates: ['strong'],
            maxPerStep: 1,
            maxPerUnit: 1,
            returnPolicy: 'after_repair',
          },
        }),
      );
      const { state, scope } = f;
      failures(state);
      transition(
        state,
        {
          kind: 'attempt_exited',
          group: scope.groupId,
          seq: scope.attemptSeq,
          exit: {
            writerTreeExited: true,
            sessionId: null,
            usage: { inputTokens: 5, outputTokens: 3 },
            failure: null,
            outsideChanges: [],
          },
        },
        1800,
      );
      expect(step(state, 1900)).toHaveLength(1);
      const writer = runningAttempt(state);
      expect(writer.specialist).toBe('strong');
      completeCurrent(state);
      expect(f.group.unitPlan?.cursor).toBe(1);
      db.runs.saveRun(state);
      const reloaded = db.runs.loadRun(state.run.id)!;
      transition(
        reloaded,
        { kind: 'commit_succeeded', group: scope.groupId, seq: writer.seq },
        2500,
      );
      expect(group(reloaded).unitPlan?.cursor).toBe(1);
      expect(step(reloaded, 2501)).toHaveLength(1);
      expect(runningAttempt(reloaded)).toMatchObject({
        specialist: 'coder',
        resumeSession: null,
        input: { singleUnit: { unitId: 'second' } },
      });
      expect(runningAttempt(reloaded).input.review?.progressRecovery).toBeUndefined();
    } finally {
      db.database.close();
    }
  });
  it.each(['paused', 'cancel', 'refresh', 'expired', 'human_only'] as const)(
    'rejects the saved claim after %s between reservation and spawn',
    (change) => {
      const { state, scope } = start();
      transition(
        state,
        {
          kind: 'attempt_exited',
          group: scope.groupId,
          seq: scope.attemptSeq,
          exit: {
            sessionId: null,
            usage: { inputTokens: 3, outputTokens: 2 },
            failure: null,
            writerTreeExited: true,
            outsideChanges: [],
          },
        },
        1820,
      );
      expect(step(state, 1821)).toHaveLength(1);
      const target = runningAttempt(state).input.singleUnit!;
      if (change === 'paused') transition(state, { kind: 'hold', hold: 'paused' }, 1822);
      if (change === 'cancel') transition(state, { kind: 'cancel', group: null }, 1822);
      if (change === 'refresh') state.run.config.runtimes.opencode.enabled = false;
      if (change === 'human_only') group(state).humanOnly = 'request';
      expect(() =>
        transition(
          state,
          { kind: 'unit_spawn_claimed', scope: target },
          change === 'expired' ? 3500 : 1823,
        ),
      ).toThrow();
      expect(group(state).singleUnit?.admissions.at(-1)?.spawned).toBe(false);
      expect(group(state).singleUnit?.continuation?.continuations).toBe(1);
    },
  );

  it.each([
    ['unknown', null, 'tokens_unknown'],
    ['exhausted', { inputTokens: 10000, outputTokens: 0 }, 'unit_tokens'],
  ] as const)('refuses repair with %s final usage', (_label, usage, reason) => {
    const { state, scope } = start();
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: scope.groupId,
        seq: scope.attemptSeq,
        exit: { sessionId: null, usage, failure: null, writerTreeExited: true, outsideChanges: [] },
      },
      1820,
    );
    expect(step(state, 1821)).toEqual([]);
    expect(group(state).attempts.at(-1)?.progressDecision?.budget?.reason).toBe(reason);
    expect(group(state).humanOnly).toBe('request');
  });

  it.each([
    [0, 1, 'max_escalations_unit'],
    [1, 0, 'max_escalations_step'],
  ] as const)(
    'honors unit %i and step %i before paying for another writer',
    (unit, stepLimit, reason) => {
      const { state } = start(unit, stepLimit);
      expect(group(state)).toMatchObject({ status: 'needs_human', humanOnly: 'request' });
      expect(group(state).attempts.at(-1)?.progressDecision?.budget?.reason).toBe(reason);
      expect(step(state)).toEqual([]);
    },
  );

  it('reissues only an unclaimed intent; a lost claim holds its fence through two SQLite reloads', () => {
    const db = temporaryStorage();
    try {
      const source = start();
      let state = source.state;
      const { scope } = source;
      const exit = {
        kind: 'attempt_exited' as const,
        seq: scope.attemptSeq,
        group: scope.groupId,
        exit: {
          usage: { inputTokens: 2, outputTokens: 4 },
          failure: null,
          sessionId: null,
          outsideChanges: [],
          writerTreeExited: false,
          writerElapsedMs: 42,
        },
      };
      transition(state, exit, 1820);
      expect(step(state, 1821)).toEqual([]);
      transition(state, { kind: 'unit_writer_exited', scope, elapsedMs: 42 }, 1822);
      expect(step(state, 1823)).toHaveLength(1);
      const target = runningAttempt(state);
      expect(target).toMatchObject({
        stepId: 'code',
        specialist: 'strong',
        resumeSession: null,
        input: {
          review: { role: 'implementation', progressRecovery: { sourceSeq: scope.attemptSeq } },
        },
      });
      expect(JSON.stringify(target.input.continuationEnvelope?.records)).toContain('receipt:2');
      const targetScope = target.input.singleUnit!;
      const reboot = () => {
        db.runs.saveRun(state);
        state = db.runs.loadRun(state.run.id)!;
        return transition(state, { kind: 'interrupted' }, 1840);
      };
      for (let i = 0; i < 2; i++) {
        expect(reboot()).toContainEqual({
          kind: 'start_attempt',
          run: state.run.id,
          group: scope.groupId,
          seq: target.seq,
        });
        expect(group(state).singleUnit?.continuation?.continuations).toBe(1);
      }
      transition(state, { kind: 'unit_spawn_claimed', scope: targetScope }, 1841);
      expect(() =>
        transition(state, { kind: 'unit_spawn_claimed', scope: targetScope }, 1841),
      ).toThrow();
      for (let i = 0; i < 2; i++) {
        expect(reboot()).toEqual([]);
        transition(state, exit, 1842);
        expect(step(state, 1843)).toEqual([]);
        expect(group(state)).toMatchObject({ status: 'needs_human', humanOnly: 'request' });
        expect(group(state).singleUnit?.admissions.at(-1)).toMatchObject({
          spawned: true,
          revoked: true,
          exited: false,
        });
        expect(group(state).singleUnit?.admissions).toHaveLength(2);
        expect(group(state).singleUnit?.spentMs).toBe(42);
      }
    } finally {
      db.database.close();
    }
  });
});
