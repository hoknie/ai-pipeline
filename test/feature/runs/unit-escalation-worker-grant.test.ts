import { expect, it, vi } from 'vitest';
import {
  WorkerTasks,
  type WorkerTasksDependencies,
} from '../../../src/feature/queue/services/worker/tasks.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { authorizeCheck } from '../../../src/feature/runs/services/verification/authorization.ts';
import { captureUnitEscalation } from '../../../src/feature/runs/types/unit/escalation.ts';
import { group, runningAttempt, step } from './helpers.ts';
import { failures, setup } from './progress-recovery-helpers.ts';

function issuedRepair() {
  const state = setup('enforce');
  const base = state.run.config.specialists.find((one) => one.slug === 'coder')!;
  const candidate = state.run.config.specialists.find((one) => one.slug === 'strong')!;
  base.queue = false;
  base.permissions = 'edit';
  base.allowCommands = ['npm test', 'npm run lint'];
  candidate.queue = true;
  candidate.permissions = 'full';
  state.run.unitEscalation = captureUnitEscalation(
    { v: 1, candidates: ['strong'], maxPerUnit: 1, maxPerStep: 1, returnPolicy: 'after_repair' },
    state.run.config,
    state.run.pipeline,
    'code',
    true,
  );
  base.allowCommands = ['npm test'];
  const { scope } = failures(state);
  transition(
    state,
    {
      kind: 'attempt_exited',
      group: scope.groupId,
      seq: scope.attemptSeq,
      exit: {
        writerTreeExited: true,
        sessionId: null,
        usage: { inputTokens: 3, outputTokens: 2 },
        failure: null,
        outsideChanges: [],
      },
    },
    1820,
  );
  step(state, 1821);
  const attempt = runningAttempt(state);
  expect(attempt.specialist).toBe('strong');
  const singleUnit = attempt.input.singleUnit!;
  transition(state, { kind: 'unit_spawn_claimed', scope: singleUnit }, 1822);
  // A refresh elsewhere in the run cannot increase an already issued worker grant.
  base.permissions = 'full';
  base.queue = true;
  return { state, owner: group(state), attempt, singleUnit };
}

it('denies queue removal by an escalated worker before reading or mutating a queued item', async () => {
  const { state, owner, attempt, singleUnit } = issuedRepair();
  const findItem = vi.fn();
  const remove = vi.fn();
  const tasks = new WorkerTasks({
    runs: {
      effects: { attemptFor: () => ({ run: state.run.id, group: owner.slug, seq: attempt.seq }) },
      states: { get: () => state },
      engine: { serial: (fn: () => Promise<unknown>) => fn() },
    },
    store: { findItem },
    items: { remove },
  } as unknown as WorkerTasksDependencies);
  await expect(tasks.remove({ token: 'worker', singleUnit, item: 'q1' })).rejects.toThrow(
    'may not add tasks to the queue',
  );
  expect(findItem).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it('caps managed command authorization by both the original ceiling and the narrower issued grant', () => {
  const { state, owner, attempt } = issuedRepair();
  const review = attempt.input.review!;
  review.verification = {
    v: 1,
    revision: 'catalog-1',
    checks: ['npm test', 'npm run lint', 'npm run build'].map((command, i) => ({
      id: `check-${i}`,
      command,
      argv: command.split(' '),
      cwd: '.',
      scope: 'target',
      source: 'approved',
      revision: 'c1',
    })),
  };
  expect(authorizeCheck(state, owner, attempt, 'check-0').command).toBe('npm test');
  for (const id of ['check-1', 'check-2']) {
    expect(() => authorizeCheck(state, owner, attempt, id)).toThrow(
      'effective specialist shell permissions',
    );
  }
});
