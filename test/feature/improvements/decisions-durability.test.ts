import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { MIGRATIONS } from '../../../src/platform/sqlite/migrations.ts';
import { decisionsFixture } from './decisions-fixture.ts';
import { GenerationRepository } from '../../../src/feature/improvements/repositories/generation.ts';
import { candidateSuppression } from '../../../src/feature/improvements/services/generation/suppression.ts';
import { entity, scope } from './fixtures.ts';
import { IMPROVEMENT_DECISIONS_MIGRATION } from '../../../src/platform/sqlite/migrations/improvement-decisions.ts';

const databases: Database[] = [];
const directories: string[] = [];
afterEach(() => {
  databases.splice(0).forEach((d) => d.close());
  directories.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
function file() {
  const directory = mkdtempSync(join(tmpdir(), 'aip-decisions-'));
  directories.push(directory);
  return join(directory, 'state.db');
}
function open(path: string, seed: boolean) {
  const database = new Database(path);
  databases.push(database);
  return decisionsFixture(database, seed);
}

it('migration from previous schema never applies a historical decision or creates an overlay', () => {
  const path = file();
  const old = new DatabaseSync(path);
  const version = MIGRATIONS.indexOf(IMPROVEMENT_DECISIONS_MIGRATION);
  expect(version).toBeGreaterThan(0);
  old.exec('BEGIN');
  for (const migration of MIGRATIONS.slice(0, version)) old.exec(migration);
  old.exec(`PRAGMA user_version = ${version}`);
  const kinds = [
    'problem',
    'hypothesis',
    'candidate',
    'experiment',
    'proposal',
    'decision',
  ] as const;
  const revisions = [1, 3, 5, 6, 8, 9];
  const entities = kinds.map((kind, i) => entity(kind, revisions[i]!));
  const historical = {
    ...scope,
    id: 'one',
    rev: 9,
    stage: 'accepted',
    policyRevision: 'policy',
    entities,
    createdAt: 1,
    updatedAt: 100,
  };
  old
    .prepare('INSERT INTO improvements VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('one', scope.repository, scope.pipeline, 9, 'accepted', null, JSON.stringify(historical));
  const tables = ['problems', 'hypotheses', 'candidates', 'experiments', 'proposals', 'decisions'];
  kinds.forEach((kind, i) => {
    const values = [kind, 'one', ...(i ? [kinds[i - 1]!] : []), JSON.stringify(entities[i])];
    old
      .prepare(`INSERT INTO improvement_${tables[i]} VALUES (${values.map(() => '?').join(', ')})`)
      .run(...values);
  });
  const decision = old.prepare('SELECT * FROM improvement_decisions').get();
  old.exec('COMMIT');
  old.close();
  const f = open(path, false);
  f.decisions.recover();
  expect(f.services.state.show({ repository: '/project', id: 'one' }).state).toEqual(historical);
  expect(f.database.prepare('SELECT * FROM improvement_decisions').get()).toEqual(decision);
  expect(f.decisions.active('/project')).toEqual([]);
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.preview).not.toHaveBeenCalled();
  expect(f.confirm).not.toHaveBeenCalled();
  expect(
    f.database.prepare('SELECT COUNT(*) AS n FROM improvement_decision_receipts').get(),
  ).toMatchObject({ n: 0 });
  expect(
    f.database.prepare('SELECT COUNT(*) AS n FROM improvement_decision_requests').get(),
  ).toMatchObject({ n: 0 });
  expect(
    f.database.prepare('SELECT COUNT(*) AS n FROM improvement_decision_previews').get(),
  ).toMatchObject({ n: 0 });
});

it('loss of response and independent connection replay one committed receipt after recovery', async () => {
  const path = file();
  const first = open(path, true);
  const input = await first.input();
  const committed = await first.decisions.decide(input, first.context);
  const second = open(path, false);
  second.decisions.recover();
  expect(await second.decisions.decide(input, second.context)).toEqual(committed);
  expect(second.decisions.active('/project')).toHaveLength(1);
  await expect(
    second.decisions.decide({ ...input, requestId: 'reject', outcome: 'rejected' }, second.context),
  ).rejects.toThrow('different decision');
  await second.decisions.rollback(
    { ...input, decisionId: committed.id, requestId: 'undo' },
    second.context,
  );
  expect(first.decisions.active('/project')).toEqual([]);
  expect(await first.decisions.decide({ ...input, requestId: 'late' }, first.context)).toEqual(
    committed,
  );
  expect(first.decisions.active('/project')).toEqual([]);
});

it('no recovery publication follows a failed commit, while retry rechecks human authority', async () => {
  const path = file();
  const first = open(path, true);
  const input = await first.input();
  first.verify.mockImplementationOnce(() => {
    throw new Error('crash before commit');
  });
  await expect(first.decisions.decide(input, first.context)).rejects.toThrow('crash');
  const second = open(path, false);
  second.decisions.recover();
  expect(second.decisions.active('/project')).toEqual([]);
  second.authorize.mockRejectedValueOnce(new Error('Revoked'));
  await expect(second.decisions.decide(input, second.context)).rejects.toThrow('Revoked');
  expect(second.decisions.active('/project')).toEqual([]);
  await second.decisions.decide(input, second.context);
  expect(second.confirm).toHaveBeenCalledTimes(1);
});

it('rollback refuses source drift and leaves the accepted version and its audit intact', async () => {
  const f = open(file(), true);
  const input = await f.input();
  const accepted = await f.decisions.decide(input, f.context);
  f.stale();
  await expect(
    f.decisions.rollback({ ...input, decisionId: accepted.id, requestId: 'undo' }, f.context),
  ).rejects.toThrow('stale');
  expect(f.decisions.active('/project')).toHaveLength(1);
  expect(
    await f.decisions.history({ repository: '/project', proposalId: 'proposal' }, f.context),
  ).toEqual([accepted]);
});

it('reset survives a new connection and historical refusal synchronization never recreates suppression', async () => {
  const path = file();
  const first = open(path, true);
  const input = await first.input();
  const refusal = await first.decisions.decide({ ...input, outcome: 'rejected' }, first.context);
  await first.decisions.reset(
    { ...input, decisionId: refusal.id, requestId: 'reset' },
    first.context,
  );
  const second = open(path, false);
  const hypothesis = second.services.state
    .show({ repository: '/project', id: 'one' })
    .state.entities.find((e) => e.kind === 'hypothesis')!;
  const result = candidateSuppression(new GenerationRepository(second.database), hypothesis, 2);
  // Reset disables active blocking but preserves the immutable refusal link for reevaluation.
  expect(result).toEqual({ blocked: false, previousDecisions: [refusal.id] });
  expect(
    await second.decisions.history(
      { repository: '/project', proposalId: 'proposal' },
      second.context,
    ),
  ).toMatchObject([{ action: 'reject' }, { action: 'reset', decisionId: refusal.id }]);
});
