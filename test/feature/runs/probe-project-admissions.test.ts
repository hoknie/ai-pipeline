import { expect, it } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { ProbeAdmissionRepository } from '../../../src/feature/runs/repositories/index.ts';
import { PROBE_LIMITS } from '../../../src/feature/runs/types/index.ts';
import {
  reserveProbes,
  restoreActive,
} from '../../../src/feature/runs/services/probes/admission.ts';

it('shares the last global place between manual/automatic projects and replays without charging', () => {
  const db = new Database(':memory:');
  try {
    const admissions = new ProbeAdmissionRepository(db, PROBE_LIMITS);
    admissions.reserve({ id: 'a', rootRunId: 'a', runs: 12, now: 1000, repository: '/a' });
    admissions.reserve({ id: 'b', rootRunId: 'b', runs: 11, now: 1000, repository: '/b' });
    const last = {
      id: 'c',
      rootRunId: 'c',
      runs: 1,
      now: 1000,
      repository: '/c',
      fingerprint: 'plan',
    };
    admissions.reserve(last);
    admissions.reserve({ ...last, now: 2000 });
    expect(() => admissions.reserve({ ...last, fingerprint: 'conflict' })).toThrow('conflicting');
    expect(() => admissions.reserve({ ...last, id: 'd', operation: 'automatic' })).toThrow(
      '24h window',
    );
    expect(db.prepare('SELECT SUM(runs) AS used FROM probe_admissions').get()).toEqual({
      used: 24,
    });
  } finally {
    db.close();
  }
});

it('reserves the last active plan slot atomically and never refunds B.3 on completion', () => {
  const db = new Database(':memory:');
  try {
    const repository = new ProbeAdmissionRepository(db, PROBE_LIMITS);
    const first = {
      id: 'manual',
      rootRunId: 'a',
      runs: 2,
      now: 1000,
      repository: '/a',
      limits: { globalConcurrency: 1, projectConcurrency: 1 },
    };
    repository.reserve(first);
    repository.reserve(first);
    const next = {
      ...first,
      id: 'automatic',
      rootRunId: 'b',
      repository: '/b',
      operation: 'automatic' as const,
      fingerprint: 'whole-plan',
    };
    expect(() => repository.reserve(next)).toThrow('global_concurrency');
    repository.reserve({ ...next, completed: () => ['manual'] });
    expect(db.prepare('SELECT SUM(runs) AS used FROM probe_admissions').get()).toEqual({ used: 4 });
    expect(() =>
      repository.reserve({
        ...first,
        id: 'other',
        limits: { projectConcurrency: 1 },
        repository: '/b',
      }),
    ).toThrow('project_concurrency');
    repository.complete('automatic');
    expect(db.prepare('SELECT SUM(runs) AS used FROM probe_admissions').get()).toEqual({ used: 4 });
  } finally {
    db.close();
  }
});

it('reacquires an inactive reservation atomically without spending its quota again', () => {
  const db = new Database(':memory:');
  try {
    const repository = new ProbeAdmissionRepository(db, PROBE_LIMITS);
    const first = {
      id: 'retry',
      rootRunId: 'source',
      runs: 12,
      now: 1000,
      repository: '/a',
      limits: { globalConcurrency: 1, projectConcurrency: 1 },
    };
    repository.reserve(first);
    repository.complete(first.id);
    repository.reserve({ ...first, id: 'other', rootRunId: 'other' });
    expect(() => repository.reserve({ ...first, now: 2000 })).toThrow('global_concurrency');
    expect(db.prepare('SELECT active FROM probe_admissions WHERE id = ?').get(first.id)).toEqual({
      active: 0,
    });
    repository.reserve({ ...first, now: 2000, completed: () => ['other'] });
    expect(
      db.prepare('SELECT active, admitted_at FROM probe_admissions WHERE id = ?').get(first.id),
    ).toEqual({ active: 1, admitted_at: 1000 });
    expect(db.prepare('SELECT SUM(runs) AS used FROM probe_admissions').get()).toEqual({
      used: 24,
    });
    expect(() =>
      repository.reserve({ ...first, id: 'third', rootRunId: 'third', runs: 1 }),
    ).toThrow('24h window');
  } finally {
    db.close();
  }
});

it('narrows project and whole-plan quotas, conservatively including unresolved old roots', () => {
  const db = new Database(':memory:');
  try {
    const admissions = new ProbeAdmissionRepository(db, PROBE_LIMITS);
    admissions.restore({ id: 'old', rootRunId: 'missing', runs: 3, now: 1000 });
    const next = {
      id: 'next',
      rootRunId: 'new',
      runs: 2,
      now: 2000,
      repository: '/a',
      limits: { projectWindowRuns: 4 },
    };
    expect(() => admissions.reserve(next)).toThrow('project_window: limit 4, used 3, requested 2');
    admissions.reserve({ ...next, runs: 1 });
    expect(() => admissions.reserve({ ...next, id: 'plan', limits: { planRuns: 1 } })).toThrow(
      'plan',
    );
    admissions.reserve({ ...next, id: 'later', now: 86_402_000 });
    expect(() =>
      admissions.reserve({ ...next, id: 'root', rootRunId: 'missing', runs: 10, now: 86_402_000 }),
    ).toThrow('task');
  } finally {
    db.close();
  }
});

it('applies server ceilings to both paths and restores missing roots only once', () => {
  const db = new Database(':memory:');
  try {
    const repository = new ProbeAdmissionRepository(db, PROBE_LIMITS);
    const admissions = {
      repository,
      states: { lookup: () => undefined },
      policy: () => ({ projectWindowRuns: 1 }),
    };
    const older = {
      experiments: [],
      probeRuns: [{ id: 'old', probeOf: 'missing', createdAt: 1000 }],
    };
    restoreActive(admissions, older, () => {});
    restoreActive(admissions, older, () => {});
    expect(() =>
      reserveProbes(admissions, { id: 'manual', run: 'other', runs: 1, now: 2000 }),
    ).toThrow('project_window');
    expect(() =>
      reserveProbes(admissions, {
        id: 'auto',
        run: 'other',
        runs: 1,
        now: 2000,
        operation: 'automatic',
        fingerprint: 'full-plan',
      }),
    ).toThrow('project_window');
    expect(db.prepare('SELECT SUM(runs) AS used FROM probe_admissions').get()).toEqual({ used: 1 });
  } finally {
    db.close();
  }
});
