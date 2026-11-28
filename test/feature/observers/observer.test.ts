import { describe, expect, it } from 'vitest';

import {
  type ObserverSettings,
  defaultObserverSettings,
  observersMayWork,
  planRepairs,
  repairAdmitted,
  repairIncidents,
  personQuestions,
  observerRuntime,
  repairPolicy,
  waitsForPerson,
} from '../../../src/feature/observers/types/index.ts';
import { checkObserverSettings } from '../../../src/feature/observers/services/settings-check.ts';
import { repairTask, transition } from '../../../src/feature/runs/machine/index.ts';
import type { Incident, RunState } from '../../../src/feature/runs/types/index.ts';

import { finish, run, step } from '../runs/helpers.ts';

function settings(patch: Partial<ObserverSettings> = {}): ObserverSettings {
  return {
    ...defaultObserverSettings(),
    enabled: true,
    projects: [{ repository: '/repo', maxWorkers: null }],
    ...patch,
  };
}

/** A run whose first group timed out. */
function failedRun(id: string, at = 1000, repository = '/repo'): RunState {
  const state = run(1, { id, now: at });
  state.run.repository = repository;
  step(state);
  transition(state, { kind: 'timed_out', group: 'group-1', seq: 1 }, at + 100);
  return state;
}

function incidentOf(state: RunState): Incident {
  const [incident] = repairIncidents(state);
  if (!incident) throw new Error('no incident');
  return incident;
}

describe('defaults', () => {
  it('start with observers off', () => {
    expect(defaultObserverSettings()).toEqual({
      enabled: false,
      workers: 1,
      maxRepairs: 5,
      repairWindowSeconds: 600,
      repairIntervalSeconds: 60,
      projects: [],
      specialist: {},
    });
  });
});

describe('incidents of a task', () => {
  it('lists failed groups and questions, with their kind', () => {
    const state = failedRun('run000000001');
    expect(repairIncidents(state)).toEqual([
      expect.objectContaining({ kind: 'failed', group: 'group-1' }),
    ]);
    const asking = run(1);
    step(asking);
    finish(asking, 'needs_human', { questions: [{ text: 'What to do?' }] });
    expect(repairIncidents(asking)).toEqual([
      expect.objectContaining({ kind: 'question', group: 'group-1' }),
    ]);
  });

  it('skips cancelled and usage-limit states', () => {
    const cancelled = run(1);
    step(cancelled);
    transition(cancelled, { kind: 'cancel', group: null }, 3000);
    expect(repairIncidents(cancelled)).toEqual([]);
    const limited = failedRun('run000000002');
    limited.groups[0]!.attempts[0]!.reason = {
      kind: 'usage_limit',
      resetsAt: 9_999_999,
    } as never;
    expect(repairIncidents(limited)).toEqual([]);
  });

  it.each(['request', 'review'] as const)(
    'never offers a question for a person only (%s)',
    (humanOnly) => {
      const state = run(1);
      step(state);
      finish(state, 'needs_human', { questions: [{ text: 'Password?' }] });
      state.groups[0]!.humanOnly = humanOnly;
      expect(repairIncidents(state)).toEqual([]);
      expect(waitsForPerson(state.groups[0]!)).toBe(true);
      expect(personQuestions(state)).toHaveLength(1);
    },
  );

  it('does not treat a cancelled group with a saved mark as waiting for a person', () => {
    const state = run(1);
    step(state);
    finish(state, 'needs_human', { questions: [{ text: 'Password?' }] });
    state.groups[0]!.humanOnly = 'request';
    transition(state, { kind: 'cancel', group: 'group-1' }, 3000);
    expect(waitsForPerson(state.groups[0]!)).toBe(false);
    expect(personQuestions(state)).toEqual([]);
  });

  it('puts the person-only rule and the mark into the task of the observer', () => {
    const state = run(2);
    step(state);
    finish(state, 'needs_human', { questions: [{ text: 'Accept?' }] });
    state.groups[0]!.humanOnly = 'review';
    const text = repairTask(state, { key: 'k', kind: 'failed', group: 'group-2', detail: '' });
    expect(text).toContain('is never yours');
    expect(text).toContain('group-1 (');
    expect(text).toContain('needs_human, question for a person only');
  });

  it('skips the keys already taken', () => {
    const state = failedRun('run000000001');
    state.run.repair.taken.push(incidentOf(state).key);
    expect(repairIncidents(state)).toEqual([]);
  });
});

describe('admission', () => {
  it('needs observers on, a connected project, no ban, no hold and attempts left', () => {
    const state = failedRun('run000000001');
    expect(repairAdmitted(state, settings())).toBe(true);
    expect(repairAdmitted(state, settings({ enabled: false }))).toBe(false);
    expect(repairAdmitted(state, settings({ projects: [] }))).toBe(false);
    state.run.repair.repairs = 5;
    expect(repairAdmitted(state, settings())).toBe(false);
    expect(repairAdmitted(state, settings({ maxRepairs: 6 }))).toBe(true);
    state.run.repair.repairs = 0;
    state.run.repair.allowed = false;
    expect(repairAdmitted(state, settings())).toBe(false);
    state.run.repair.allowed = true;
    state.run.hold = 'paused';
    expect(repairAdmitted(state, settings())).toBe(false);
    state.run.hold = null;
    // A task given up to a person waits until a person returns it.
    state.run.repair.givenUp = true;
    expect(repairAdmitted(state, settings())).toBe(false);
    expect(repairAdmitted(state, settings({ maxRepairs: 50 }))).toBe(false);
    state.run.repair.givenUp = false;
    expect(repairAdmitted(state, settings())).toBe(true);
  });

  it('distinguishes working with a task from admitting its incidents', () => {
    const state = failedRun('run000000001');
    state.run.repair.givenUp = true;
    // The observer may not work with a given-up task, but the project stays connected.
    expect(observersMayWork(state, settings())).toBe(true);
    expect(repairAdmitted(state, settings())).toBe(false);
  });
});

describe('exhaustion of the window', () => {
  it('marks a task whose window is spent or that is given up, with an incident open', () => {
    const policy = repairPolicy(settings());
    const spent = failedRun('run000000001');
    spent.run.repair.repairs = 5;
    expect(policy.exhausted(spent)).toBe(true);
    expect(policy.exhausted(failedRun('run000000002'))).toBe(false);
    // The mark of a give-up works alone: the incident of a rejected report sits in `taken`.
    const given = failedRun('run000000003');
    given.run.repair.givenUp = true;
    given.run.repair.taken = [incidentOf(given).key];
    expect(repairIncidents(given)).toEqual([]);
    expect(policy.exhausted(given)).toBe(true);
  });

  it('stays quiet on tasks an observer is not needed for', () => {
    const policy = repairPolicy(settings());
    const person = run(1);
    step(person);
    finish(person, 'needs_human', { questions: [{ text: 'Password?' }] });
    person.groups[0]!.humanOnly = 'review';
    person.run.repair.repairs = 5;
    expect(policy.exhausted(person)).toBe(false);
    // The limit is read from the live settings: raising it un-exhausts the window.
    const spent = failedRun('run000000001');
    spent.run.repair.repairs = 5;
    expect(policy.exhausted(spent)).toBe(true);
    expect(repairPolicy(settings({ maxRepairs: 6 })).exhausted(spent)).toBe(false);
  });
});

describe('worker pool of observers', () => {
  const none = new Map<string, number>();
  /** After every pause: the tests here care about the pool, not about pacing. */
  const NOW = Number.POSITIVE_INFINITY;

  it('takes the oldest incidents first, up to workers', () => {
    const newer = failedRun('run000000001', 5000);
    const older = failedRun('run000000002', 1000);
    const third = failedRun('run000000003', 3000);
    const plan = planRepairs(settings({ workers: 2 }), [newer, older, third], none, NOW);
    expect(plan.map((start) => start.state.run.id)).toEqual(['run000000002', 'run000000003']);
  });

  it('counts running repairs against workers and maxWorkers', () => {
    const busy = failedRun('run000000001');
    busy.run.repair.incident = incidentOf(busy);
    const other = failedRun('run000000002');
    expect(planRepairs(settings(), [busy, other], none, NOW)).toEqual([]);
    expect(planRepairs(settings({ workers: 2 }), [busy, other], none, NOW)).toHaveLength(1);
    const limited = settings({
      workers: 5,
      projects: [{ repository: '/repo', maxWorkers: 1 }],
    });
    expect(planRepairs(limited, [busy, other], none, NOW)).toEqual([]);
  });

  it('starts nothing when off, held by a limit of the runtime, or a task has a repair', () => {
    const state = failedRun('run000000001');
    expect(planRepairs(settings({ enabled: false }), [state], none, NOW)).toEqual([]);
    expect(planRepairs(settings(), [state], new Map([['claude', 9]]), NOW)).toEqual([]);
    expect(
      planRepairs(
        settings({ specialist: { runtime: 'opencode' } }),
        [state],
        new Map([['claude', 9]]),
        NOW,
      ),
    ).toHaveLength(1);
    state.run.repair.incident = incidentOf(state);
    expect(planRepairs(settings(), [state], none, NOW)).toEqual([]);
  });

  it('stops giving a task to observers after maxRepairs', () => {
    const state = failedRun('run000000001');
    state.run.repair.repairs = 5;
    expect(planRepairs(settings(), [state], none, NOW)).toEqual([]);
  });
});

describe('pause after a failed repair', () => {
  const none = new Map<string, number>();

  it('takes no incident during the pause, however many times the runs are reviewed', () => {
    const state = failedRun('run000000001');
    state.run.repair.retryAt = 10_000;
    expect(planRepairs(settings(), [state], none, 5_000)).toEqual([]);
    expect(planRepairs(settings(), [state], none, 9_999)).toEqual([]);
    expect(planRepairs(settings(), [state], none, 9_999)).toEqual([]);
  });

  it('takes the incident again once the pause is over', () => {
    const state = failedRun('run000000001');
    state.run.repair.retryAt = 10_000;
    expect(planRepairs(settings(), [state], none, 10_000)).toHaveLength(1);
    expect(planRepairs(settings(), [state], none, 10_001)).toHaveLength(1);
  });

  it('takes a task without a pause at once, also when another task waits', () => {
    const paused = failedRun('run000000001');
    paused.run.repair.retryAt = 10_000;
    const ready = failedRun('run000000002');
    const plan = planRepairs(settings({ workers: 2 }), [paused, ready], none, 5_000);
    expect(plan.map((start) => start.state.run.id)).toEqual(['run000000002']);
  });

  it('still answers takesIncident for a task in the pause', () => {
    const state = failedRun('run000000001');
    state.run.repair.retryAt = 10_000;
    const policy = repairPolicy(settings());
    expect(policy.takesIncident(state)).toBe(true);
    expect(policy.admitted(state)).toBe(true);
    expect(repairAdmitted(state, settings())).toBe(true);
  });
});

describe('task of the observer', () => {
  it('names the incident, the groups and the tools', () => {
    const state = failedRun('run000000001');
    const text = repairTask(state, incidentOf(state));
    expect(text).toContain('swarm_repair_retry');
    expect(text).toContain('group-1');
    expect(text).toContain('failed');
  });

  it('adds the conflicts of a delivery', () => {
    const state = failedRun('run000000001');
    const incident: Incident = { key: 'k', kind: 'delivery', group: 'group-1', detail: 'x' };
    const text = repairTask(state, incident, { conflicts: ['src/a.ts'] });
    expect(text).toContain('<<<<<<<');
    expect(text).toContain('- src/a.ts');
  });
});

describe('settings check', () => {
  it('rejects the removed answerHumanOnly key', () => {
    const check = checkObserverSettings({ answerHumanOnly: true }, settings(), new Set());
    expect(check.settings).toBeNull();
    expect(check.errors).toContainEqual({ path: 'answerHumanOnly', message: 'unknown key' });
  });

  it('rejects a wrong window and interval with their field paths', () => {
    const check = checkObserverSettings(
      { repairWindowSeconds: 0, repairIntervalSeconds: 4000 },
      settings(),
      new Set(['/repo']),
    );
    expect(check.settings).toBeNull();
    expect(check.errors).toContainEqual({
      path: 'repairWindowSeconds',
      message: 'must be an integer from 1 to 86400',
    });
    expect(check.errors).toContainEqual({
      path: 'repairIntervalSeconds',
      message: 'must be an integer from 1 to 3600',
    });
  });

  it('keeps the window and the interval it saved, and the rest as it was', () => {
    const check = checkObserverSettings(
      { repairWindowSeconds: 300, repairIntervalSeconds: 120 },
      settings(),
      new Set(['/repo']),
    );
    expect(check.settings).toMatchObject({
      enabled: true,
      repairWindowSeconds: 300,
      repairIntervalSeconds: 120,
    });
  });
});

describe('unavailable runtimes', () => {
  /** A run whose first group failed because its runtime is off. */
  function disabledRun(
    id: string,
    kind: 'runtime_disabled' | 'runtime_not_found' = 'runtime_disabled',
  ) {
    const state = run(1, { id, now: 1000 });
    state.run.repository = '/repo';
    step(state);
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: 'group-1',
        seq: 1,
        exit: {
          sessionId: null,
          usage: null,
          failure: { kind, runtime: 'claude' },
          outsideChanges: [],
        },
      },
      1100,
    );
    return state;
  }
  const off = (_repository: string, runtime: string) => runtime === 'claude';
  const none = new Map<string, number>();
  const NOW = Number.POSITIVE_INFINITY;

  it.each(['runtime_disabled', 'runtime_not_found'] as const)(
    'hides a group that failed with %s while its runtime is unavailable',
    (kind) => {
      const state = disabledRun('run000000001', kind);
      expect(state.groups[0]?.status).toBe('failed');
      expect(repairIncidents(state)).toHaveLength(1);
      expect(repairIncidents(state, off)).toEqual([]);
      expect(repairIncidents(state, () => false)).toHaveLength(1);
      expect(planRepairs(settings(), [state], none, NOW, off)).toEqual([]);
      expect(planRepairs(settings(), [state], none, NOW)).toHaveLength(1);
    },
  );

  it('keeps a timeout an incident when the runtime is off', () => {
    const state = failedRun('run000000001');
    expect(repairIncidents(state, off)).toHaveLength(1);
  });

  it('does not admit a task while the runtime of the observer is unavailable', () => {
    const state = failedRun('run000000001');
    expect(observerRuntime(settings())).toBe('claude');
    expect(observerRuntime(settings({ specialist: { runtime: 'opencode' } }))).toBe('opencode');
    expect(repairAdmitted(state, settings(), off)).toBe(false);
    expect(planRepairs(settings(), [state], none, NOW, off)).toEqual([]);
    expect(repairAdmitted(state, settings({ specialist: { runtime: 'opencode' } }), off)).toBe(
      true,
    );
  });

  it('gives the policy of the settings under the availability', () => {
    const state = disabledRun('run000000001');
    expect(repairPolicy(settings(), off).takesIncident(state)).toBe(false);
    expect(repairPolicy(settings(), off).admitted(state)).toBe(false);
    expect(repairPolicy(settings()).takesIncident(state)).toBe(true);
    expect(repairPolicy(settings(), () => false).admitted(state)).toBe(true);
  });
});
