import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { Database, MIGRATIONS } from '../../../src/platform/sqlite/index.ts';
import { ProbeAdmissionRepository } from '../../../src/feature/runs/repositories/index.ts';
import { PROBE_LIMITS } from '../../../src/feature/runs/types/index.ts';
import { config } from '../../feature/runs/helpers.ts';
import { AgentBudgetRepository } from '../../../src/feature/improvements/repositories/agent-budget.ts';
import { AgentBudgetService } from '../../../src/feature/improvements/services/agent-budget.ts';

it('backfills trusted root projects without losing unresolved admissions or charging twice on restart', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'aip-admission-migrate-')), 'state.db');
  const version = MIGRATIONS.findIndex((sql) =>
    sql.includes('ALTER TABLE probe_admissions ADD COLUMN repository'),
  );
  expect(version).toBeGreaterThan(0);
  const old = new DatabaseSync(path);
  MIGRATIONS.slice(0, version).forEach((sql) => old.exec(sql));
  old.exec(`PRAGMA user_version = ${version}`);
  old
    .prepare(
      `INSERT INTO runs
    (id, repository, pipeline, base_commit, branch, created_at, config_json, dirty_warning, next_merge_seq)
    VALUES ('known', '/trusted', 'pipeline', 'base', 'branch', 1000, ?, 0, 0)`,
    )
    .run(JSON.stringify(config()));
  old.exec(`INSERT INTO probe_admissions (id, root_run_id, admitted_at, runs)
    VALUES ('a', 'known', 1000, 4), ('b', 'missing', 1000, 3)`);
  old.close();
  for (let reopen = 0; reopen < 2; reopen += 1) {
    const db = new Database(path);
    try {
      expect(
        db.prepare('SELECT id, repository, runs FROM probe_admissions ORDER BY id').all(),
      ).toEqual([
        { id: 'a', repository: '/trusted', runs: 4 },
        { id: 'b', repository: null, runs: 3 },
      ]);
      const admissions = new ProbeAdmissionRepository(db, PROBE_LIMITS);
      admissions.restore({ id: 'b', rootRunId: 'missing', runs: 3, now: 1000 });
      expect(() =>
        admissions.reserve({
          id: 'next',
          rootRunId: 'other',
          runs: 1,
          now: 2000,
          repository: '/other',
          limits: { projectWindowRuns: 3 },
        }),
      ).toThrow('project_window');
      expect(db.prepare('SELECT SUM(runs) AS used FROM probe_admissions').get()).toEqual({
        used: 7,
      });
    } finally {
      db.close();
    }
  }
});

it('upgrades cost-only reservations as unknown tokens rather than granting free token budget', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'aip-token-migrate-')), 'state.db');
  const version = MIGRATIONS.findIndex((sql) => sql.includes('ADD COLUMN reserved_tokens'));
  expect(version).toBeGreaterThan(0);
  const old = new DatabaseSync(path);
  MIGRATIONS.slice(0, version).forEach((sql) => old.exec(sql));
  old.exec(`PRAGMA user_version = ${version}`);
  old.exec(`INSERT INTO improvement_agent_budgets
    (id, stage, attempt, repository, fingerprint, admitted_at, timeout_ms, reserved, finished_at, measured)
    VALUES ('old', 'analysis', 1, '/repo', 'old-plan', 1000, 100, 5, 2000, 0)`);
  old.close();
  const db = new Database(path);
  try {
    const service = new AgentBudgetService(db, new AgentBudgetRepository(db));
    expect(service.usage('analysis', 3000)).toMatchObject({
      charged: 0,
      chargedTokens: 0,
      unknownTokens: 1,
      unboundedTokens: 1,
    });
    expect(() =>
      service.reserve({
        id: 'new',
        stage: 'analysis',
        attempt: 1,
        repository: '/repo',
        fingerprint: 'new-plan',
        now: 3000,
        timeoutMs: 100,
        upperBound: 1,
        upperBoundTokens: 1,
        guaranteed: true,
        limits: {
          global24h: 10,
          project24h: 10,
          global24hTokens: 100,
          project24hTokens: 100,
          globalSlots: 1,
          projectSlots: 1,
          maxAttempts: 1,
          maxTimeoutMs: 100,
          perAttempt: 1,
          perAttemptTokens: 1,
        },
      }),
    ).toThrow('token budget');
  } finally {
    db.close();
  }
});
