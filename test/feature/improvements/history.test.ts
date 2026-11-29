import { describe, expect, it, vi } from 'vitest';

import { createHistoryPort, terminalFacts } from '../../../src/app/improvements/history.ts';
import type { FailReason, RunState } from '../../../src/feature/runs/types/index.ts';
import { newGroup, REPAIR_GROUP } from '../../../src/feature/runs/types/index.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import {
  NETWORK_FAILURE_LIMIT,
  NETWORK_RETRY_MS,
} from '../../../src/feature/network/types/index.ts';
import { temporaryStorage } from '../storage.ts';
import { finish, group, run, step } from '../runs/helpers.ts';

/** Real machine-produced attempt/report shape, then settled as a terminal failed task. */
function rejected(review = true): RunState {
  const state = run(1);
  state.run.origin = 'ordinary';
  if (review) {
    step(state);
    finish(state, 'done');
    step(state);
    finish(state, 'done');
  }
  step(state);
  finish(state, 'rejected', { now: 2000 });
  group(state).status = 'failed';
  state.run.finishedAt = 3000;
  return state;
}

describe('terminal run history evidence', () => {
  it.each([
    { review: true, reason: 'review_return', stepId: 'review' },
    { review: false, reason: 'rejection', stepId: 'plan' },
  ])('classifies a typed $reason report', ({ review, reason, stepId }) => {
    const state = rejected(review);
    expect(terminalFacts(state)).toEqual([
      {
        id: `runs/${state.run.id}/groups/group-1/attempts/${review ? 3 : 1}/rejected`,
        rootId: state.run.id,
        repository: '/repo',
        pipeline: 'feature',
        step: stepId,
        origin: 'ordinary',
        reason,
        at: 2000,
        evidenceRef: `runs/${state.run.id}/groups/group-1/attempts/${review ? 3 : 1}`,
      },
    ]);
    expect(terminalFacts(structuredClone(state))).toEqual(terminalFacts(state));
  });

  it.each(['research', 'probe', 'experiment', 'unknown', undefined] as const)(
    'excludes %s provenance even without a probe parent',
    (origin) => {
      const state = rejected();
      if (origin === undefined) delete state.run.origin;
      else state.run.origin = origin;
      expect(state.run.probeOf).toBeNull();
      expect(terminalFacts(state)).toEqual([]);
    },
  );

  it('does not transfer a probe descendant vote to its ordinary parent', () => {
    const state = rejected();
    state.run.probeOf = 'ordinary-parent';
    expect(terminalFacts(state)).toEqual([]);
  });

  it.each(['open timestamp', 'open group', 'active repair'])(
    'excludes an unfinished run: %s',
    (form) => {
      const state = rejected();
      if (form === 'open timestamp') state.run.finishedAt = null;
      if (form === 'open group') group(state).status = 'running';
      if (form === 'active repair') {
        state.repair = newGroup(REPAIR_GROUP, 'Repair', 'repair', -1);
      }
      expect(terminalFacts(state)).toEqual([]);
    },
  );

  it('ignores repair/service groups even when incorrectly present among work groups', () => {
    const state = rejected();
    const repair = structuredClone(group(state));
    repair.slug = REPAIR_GROUP;
    state.groups = [repair];
    state.repair = repair;
    expect(terminalFacts(state)).toEqual([]);
  });

  it('does not infer delivery conflicts from a mutable latest result or prose', () => {
    const state = rejected(false);
    group(state).attempts = [];
    group(state).delivery = {
      ...group(state).delivery,
      state: 'apply_failed',
      reason: 'conflict: attempt limit reached',
      finishedAt: 4000,
    };
    expect(terminalFacts(state)).toEqual([]);
    group(state).delivery.conflicts = ['source.ts'];
    expect(terminalFacts(state)).toEqual([]);
    group(state).delivery.state = 'applied';
    expect(terminalFacts(state)).toEqual([]);
  });

  it('recognizes a machine-accepted rejection ceiling', () => {
    const state = run(1);
    state.run.origin = 'ordinary';
    step(state);
    finish(state, 'done');
    for (let index = 0; index < 4; index++) {
      step(state);
      finish(state, 'done');
      step(state);
      finish(state, 'rejected', { now: 2000 + index });
    }
    expect(group(state).status).toBe('needs_human');
    transition(state, { kind: 'cancel', group: null }, 3000);
    expect(terminalFacts(state).filter((fact) => fact.reason === 'attempt_limit')).toEqual([
      expect.objectContaining({ at: 2003, evidenceRef: expect.stringContaining('/attempts/9') }),
    ]);
  });

  it('does not reinterpret legacy raw reports and counters as accepted transitions', () => {
    const state = rejected();
    const attempt = structuredClone(group(state).attempts.at(-1)!);
    group(state).attempts = Array.from({ length: 4 }, (_, index) => ({
      ...structuredClone(attempt),
      report: { ...attempt.report!, rejection: undefined },
      seq: index + 1,
      finishedAt: 2000 + index,
    }));
    group(state).rejections.review = 4;
    expect(terminalFacts(state)).toEqual([]);
    group(state).rejections = {};
    group(state).reason = 'max attempts exceeded';
    expect(terminalFacts(state).some((fact) => fact.reason === 'attempt_limit')).toBe(false);
  });

  it.each<FailReason>([
    { kind: 'network', problem: 'attempt limit exhausted: conflict' },
    { kind: 'usage_limit', resetsAt: null },
    { kind: 'runtime_not_found', runtime: 'opencode' },
    { kind: 'provider_missing', provider: 'missing', chain: 'main' },
    { kind: 'spawn', message: 'rejected' },
    { kind: 'timeout' },
    { kind: 'no_report' },
    { kind: 'git', message: 'conflict' },
  ])('never promotes $kind infrastructure failure into harness evidence', (failure) => {
    const state = run(1);
    state.run.origin = 'ordinary';
    step(state);
    const attempt = group(state).attempts[0]!;
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: group(state).slug,
        seq: attempt.seq,
        exit: { sessionId: null, usage: null, failure, outsideChanges: [] },
      },
      2000,
    );
    group(state).status = 'failed';
    group(state).reason = 'attempt limit exhausted';
    group(state).rejections.review = 99;
    state.run.finishedAt = 3000;
    expect(terminalFacts(state)).toEqual([]);
  });

  it('ignores unfinished or infrastructure-failed reports even if they contain rejection text', () => {
    const state = rejected();
    const attempt = group(state).attempts.at(-1)!;
    attempt.reason = { kind: 'network', problem: 'API offline' };
    expect(terminalFacts(state)).toEqual([]);
    attempt.reason = null;
    attempt.status = 'running';
    expect(terminalFacts(state)).toEqual([]);
    attempt.status = 'finished';
    attempt.report!.verdict = 'done';
    attempt.report!.summary = 'rejected due to conflict, attempts exhausted';
    expect(terminalFacts(state)).toEqual([]);
  });

  it('does not call actual exhaustion of the network retry ceiling a harness attempt limit', () => {
    const state = run(1);
    state.run.origin = 'ordinary';
    let now = 1500;
    for (let index = 0; index < NETWORK_FAILURE_LIMIT; index++) {
      step(state, now);
      transition(
        state,
        {
          kind: 'attempt_exited',
          group: group(state).slug,
          seq: group(state).attempts.at(-1)!.seq,
          exit: {
            sessionId: null,
            usage: null,
            failure: { kind: 'network', problem: 'offline' },
            outsideChanges: [],
          },
        },
        now + 1,
      );
      now += NETWORK_RETRY_MS + 2;
    }
    expect(group(state).status).toBe('failed');
    expect(state.run.finishedAt).not.toBeNull();
    expect(terminalFacts(state)).toEqual([]);
  });
});

describe('persisted run creation provenance', () => {
  it('does not declare unmarked createRun callers ordinary', () => {
    expect(run(1).run.origin).toBe('unknown');
  });

  it.each(['ordinary', 'research', 'probe', 'experiment', 'unknown'] as const)(
    'round-trips explicit %s provenance without deriving it from probeOf',
    (origin) => {
      const store = temporaryStorage();
      try {
        const state = rejected();
        state.run.origin = origin;
        store.runs.saveRun(state);
        const loaded = store.runs.loadRun(state.run.id)!;
        expect(loaded.run.origin).toBe(origin);
        expect(terminalFacts(loaded).length).toBe(origin === 'ordinary' ? 1 : 0);
        store.database.prepare('UPDATE runs SET origin = NULL WHERE id = ?').run(state.run.id);
        const legacy = store.runs.loadRun(state.run.id)!;
        expect(legacy.run.origin).toBe('unknown');
        expect(terminalFacts(legacy)).toEqual([]);
      } finally {
        store.database.close();
      }
    },
  );
});

describe('full-window history rescans', () => {
  it('paginates all creation history and sees a late delivery on an old finished task', async () => {
    const recent = rejected();
    const old = rejected();
    old.run.id = 'old-root';
    old.run.createdAt = 1;
    old.run.finishedAt = 2;
    group(old).attempts = [];
    const page = vi.fn((_limit: number, before?: string) =>
      before ? { runs: [old], next: null } : { runs: [recent], next: '1.old-root' },
    );
    const history = createHistoryPort({ states: { page } });
    const scope = { repository: '/repo', pipeline: 'feature', since: 3000, until: 5000 };
    expect(await history.read(scope)).toEqual([]);
    group(old).status = 'merged';
    old.run.config.delivery.auto = false;
    transition(old, { kind: 'deliver_requested', groups: null, force: false, files: [] }, 3500);
    transition(
      old,
      {
        kind: 'delivery_finished',
        result: { kind: 'refused', conflict: true, files: ['late.ts'], reason: 'overlap' },
      },
      4000,
    );
    const facts = await history.read(scope);
    expect(facts).toEqual([
      expect.objectContaining({ rootId: 'old-root', reason: 'apply_conflict', at: 4000 }),
    ]);
    expect(await history.read(scope)).toEqual(facts);
    expect(page).toHaveBeenCalledWith(100, undefined, '/repo');
    expect(page).toHaveBeenCalledWith(100, '1.old-root', '/repo');
  });

  it('filters the active (since, until] window and pipeline', async () => {
    const state = rejected();
    const history = createHistoryPort({
      states: { page: () => ({ runs: [state], next: null }) },
    });
    const scope = { repository: '/repo', pipeline: 'feature', since: 1000, until: 2000 };
    expect(await history.read(scope)).toHaveLength(1);
    expect(await history.read({ ...scope, since: 2000 })).toEqual([]);
    expect(await history.read({ ...scope, until: 1999 })).toEqual([]);
    expect(await history.read({ ...scope, pipeline: 'other' })).toEqual([]);
  });
});
