import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { MIGRATIONS } from '../../../src/platform/sqlite/migrations.ts';
import { createImprovementsServices } from '../../../src/feature/improvements/services/index.ts';
import type { ImprovementPolicyPort } from '../../../src/feature/improvements/ports/index.ts';
import { command, events, scope } from './fixtures.ts';
import { improvementDetailSchema } from '../../../src/presentation/ipc/contract/improvements/state.ts';
import { improvementDetailView } from '../../../src/presentation/ipc/views/improvements/state.ts';

const directories: string[] = [];
const databases: Database[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
function path(): string {
  const directory = mkdtempSync(join(tmpdir(), 'aip-improvements-'));
  directories.push(directory);
  return join(directory, 'state.db');
}
function open(file = ':memory:') {
  const database = new Database(file);
  databases.push(database);
  let effective: ReturnType<ImprovementPolicyPort['resolve']> = {
    mode: 'automatic_probes',
    revision: 'policy',
  };
  let broken = false;
  const state = createImprovementsServices({
    database,
    now: () => 100,
    policy: {
      resolve: () => {
        if (broken) throw new Error('Invalid policy YAML');
        return effective;
      },
    },
  }).state;
  return {
    database,
    state,
    breakPolicy: () => {
      broken = true;
    },
    changePolicy: () => {
      effective = { ...effective, revision: 'changed' };
    },
    setPolicy: (policy: ReturnType<ImprovementPolicyPort['resolve']>) => {
      effective = policy;
    },
  };
}
function chain(state: ReturnType<typeof open>['state'], count = 9) {
  return events()
    .slice(0, count)
    .map((event, index) => state.record(command(index + 1, event)))
    .at(-1)!;
}

describe('improvement durable state', () => {
  it.each(['unsafe', 'insufficient'] as const)(
    'round-trips concluded %s history through IPC schema and restart',
    (outcome) => {
      const file = path();
      const first = open(file);
      chain(first.state, 6);
      first.state.record(command(7, { type: 'evaluate', outcome, comparisonRef: 'comparison' }));
      first.state.record(command(8, { type: 'conclude', outcome }));
      const before = first.state.show({ repository: scope.repository, id: 'one' });
      expect(improvementDetailSchema.parse(improvementDetailView(before))).toEqual(
        improvementDetailView(before),
      );
      expect(before.state.stage).toBe(outcome);
      const reopened = open(file).state.show({ repository: scope.repository, id: 'one' });
      expect(improvementDetailSchema.parse(improvementDetailView(reopened))).toEqual(
        improvementDetailView(before),
      );
    },
  );

  it('rejects invalid wait reason and times without any durable changes', () => {
    const { state, database } = open();
    chain(state, 2);
    const before = state.show({ repository: scope.repository, id: 'one' });
    for (const event of [
      { type: 'wait' as const, reason: { code: '' } },
      { type: 'wait' as const, reason: { code: 'budget', scope: '' } },
      { type: 'wait' as const, reason: { code: 'budget' }, nextAt: Infinity },
      { type: 'wait' as const, reason: { code: 'budget', nextAt: Infinity } },
      { type: 'wait' as const, reason: { code: 'budget', used: NaN } },
    ]) {
      expect(() => state.record(command(3, event))).toThrow('reason or time');
      expect(state.show({ repository: scope.repository, id: 'one' })).toEqual(before);
      expect(database.prepare('SELECT COUNT(*) AS n FROM improvement_intents').get()).toMatchObject(
        { n: 0 },
      );
    }
    expect(
      state.record(command(3, { type: 'wait', reason: { code: 'budget' }, nextAt: 200 })).stage,
    ).toBe('waiting');
  });

  it.each(['pause', 'cancel'] as const)(
    'permits %s with the durable policy version when configuration is corrupt, without new effects',
    (type) => {
      const { state, database, breakPolicy } = open();
      chain(state, 2);
      breakPolicy();
      expect(() => state.record(command(3, events()[2]!))).toThrow('Invalid policy YAML');
      expect(() =>
        state.record({
          ...command(3, { type, reason: { code: 'stop' } }),
          policyRevision: 'unverifiable',
        }),
      ).toThrow('policy revision conflict');
      expect(state.record(command(3, { type, reason: { code: 'stop' } })).stage).toBe(
        type === 'pause' ? 'paused' : 'cancelled',
      );
      expect(database.prepare('SELECT COUNT(*) AS n FROM improvement_intents').get()).toMatchObject(
        { n: 0 },
      );
      expect(state.show({ repository: scope.repository, id: 'one' }).history).toHaveLength(3);
    },
  );

  it.each(['shownDigest', 'shownRevision'] as const)(
    'rejects an actual %s decision mismatch with untouched history and entities',
    (field) => {
      const { state, database } = open();
      chain(state, 8);
      const before = state.show({ repository: scope.repository, id: 'one' });
      const decision = command(9, events()[8]!);
      if (decision.event.type !== 'decide') throw new Error('Decision fixture required');
      if (field === 'shownDigest') decision.event.entity.shownDigest = 'another-result';
      else decision.event.entity.shownRevision = 7;
      expect(() => state.record(decision)).toThrow('shown candidate and revision');
      expect(state.show({ repository: scope.repository, id: 'one' })).toEqual(before);
      expect(
        database.prepare('SELECT COUNT(*) AS n FROM improvement_decisions').get(),
      ).toMatchObject({ n: 0 });
      expect(state.record(command(9, events()[8]!)).stage).toBe('accepted');
    },
  );

  it('uses the last durable version when damaged policy is returned without a revision', () => {
    const { state, setPolicy } = open();
    chain(state, 2);
    setPolicy({ mode: 'off', revision: '', unavailableReason: { code: 'invalid_policy' } });
    expect(() =>
      state.record({
        ...command(3, { type: 'pause', reason: { code: 'stop' } }),
        policyRevision: 'unknown',
      }),
    ).toThrow('policy revision conflict');
    expect(state.record(command(3, { type: 'pause', reason: { code: 'stop' } })).stage).toBe(
      'paused',
    );
    const before = state.show({ repository: scope.repository, id: 'one' });
    expect(() => state.record(command(4, { type: 'resume' }))).toThrow('policy revision conflict');
    expect(state.show({ repository: scope.repository, id: 'one' })).toEqual(before);
    expect(state.record(command(4, { type: 'cancel', reason: { code: 'stop' } })).stage).toBe(
      'cancelled',
    );
  });

  it.each(['baseSnapshot', 'resultSnapshot'] as const)(
    'rejects missing, empty or non-string %s without partial writes',
    (field) => {
      const { state, database } = open();
      const before = chain(state, 4);
      for (const value of [undefined, '', '   ', null, 42, {}]) {
        const candidate = command(5, events()[4]!);
        if (candidate.event.type !== 'candidate') throw new Error('Candidate fixture required');
        (candidate.event.entity as unknown as Record<string, unknown>)[field] = value;
        expect(() => state.record(candidate)).toThrow('Candidate snapshots');
        const detail = state.show({ repository: scope.repository, id: 'one' });
        expect(detail.state).toEqual(before);
        expect(detail.history).toHaveLength(4);
        expect(
          database.prepare('SELECT COUNT(*) AS n FROM improvement_candidates').get(),
        ).toMatchObject({ n: 0 });
        expect(
          database.prepare('SELECT COUNT(*) AS n FROM improvement_intents').get(),
        ).toMatchObject({ n: 0 });
      }
      expect(state.record(command(5, events()[4]!)).stage).toBe('candidate');
    },
  );

  it.each([
    { mode: 'off' as const, reason: 'global_disabled' },
    { mode: 'off' as const, reason: { code: 'project_consent_required' } },
    { mode: 'automatic_probes' as const, reason: { code: 'model_unavailable' } },
  ])(
    'allows safe controls under blocked policy $reason, but requires its current revision',
    ({ mode, reason }) => {
      for (const type of ['pause', 'wait', 'cancel', 'stale', 'fail'] as const) {
        const { state, database, setPolicy } = open();
        chain(state, 2);
        setPolicy({ mode, revision: 'disabled-policy', unavailableReason: reason });
        const control = command(3, { type, reason: { code: 'operator_stop' } });
        expect(() => state.record(control)).toThrow('policy revision conflict');
        expect(state.show({ repository: scope.repository, id: 'one' }).state.rev).toBe(2);
        control.policyRevision = 'disabled-policy';
        const result = state.record(control);
        expect(result.stage).toBe(
          { pause: 'paused', wait: 'waiting', cancel: 'cancelled', stale: 'stale', fail: 'failed' }[
            type
          ],
        );
        expect(result.policyRevision).toBe('disabled-policy');
        expect(result.entities).toHaveLength(1);
        expect(
          database.prepare('SELECT COUNT(*) AS n FROM improvement_intents').get(),
        ).toMatchObject({ n: 0 });
        expect(state.show({ repository: scope.repository, id: 'one' }).history).toHaveLength(3);
        if (type === 'pause' || type === 'wait') {
          expect(() =>
            state.record({ ...command(4, { type: 'resume' }), policyRevision: 'disabled-policy' }),
          ).toThrow('policy is unavailable');
          expect(state.show({ repository: scope.repository, id: 'one' }).state.rev).toBe(3);
          setPolicy({ mode: 'automatic_probes', revision: 'enabled-again' });
          expect(() =>
            state.record({ ...command(4, { type: 'resume' }), policyRevision: 'disabled-policy' }),
          ).toThrow('policy revision conflict');
          expect(
            state.record({ ...command(4, { type: 'resume' }), policyRevision: 'enabled-again' })
              .stage,
          ).toBe('analyzing');
        }
      }
    },
  );

  it('persists all six immutable entities, history and intent across restart', () => {
    const file = path();
    const first = open(file);
    const result = chain(first.state);
    expect(result.stage).toBe('accepted');
    expect(result.entities.map((item) => item.kind)).toEqual([
      'problem',
      'hypothesis',
      'candidate',
      'experiment',
      'proposal',
      'decision',
    ]);
    const second = open(file);
    expect(second.state.show({ repository: scope.repository, id: 'one' }).state).toEqual(result);
    expect(second.state.show({ repository: scope.repository, id: 'one' }).history).toHaveLength(9);
    expect(second.state.record(command(1, events()[0]!)).stage).toBe('observed');
    expect(second.state.show({ repository: scope.repository, id: 'one' }).history).toHaveLength(9);
    expect(() => second.state.record(command(10, { type: 'analyze' }))).toThrow('terminal');
    expect(
      second.state.list({
        repository: scope.repository,
        stage: 'accepted',
        pipeline: scope.pipeline,
      }).total,
    ).toBe(1);
    expect(second.state.list({ repository: '/other' }).items).toEqual([]);
    expect(() => second.state.show({ repository: '/other', id: 'one' })).toThrow('not found');
  });

  it('returns exact saved result before revision/policy checks; conflicting event and scope do not write', () => {
    const { state, changePolicy } = open();
    const observed = state.record(command(1, events()[0]!));
    state.record(command(2, events()[1]!));
    changePolicy();
    expect(state.record(command(1, events()[0]!))).toEqual(observed);
    expect(() => state.record({ ...command(1, events()[0]!), pipeline: 'other' })).toThrow(
      'event conflict',
    );
    expect(() => state.record({ ...command(3, events()[2]!), pipeline: 'other' })).toThrow(
      'scope mismatch',
    );
    expect(state.show({ repository: scope.repository, id: 'one' }).history).toHaveLength(2);
    expect(() => state.record(command(3, events()[2]!))).toThrow('policy revision');
  });

  it('serializes two decisions from the same revision across connections', () => {
    const file = path();
    const first = open(file);
    chain(first.state, 8);
    const second = open(file);
    first.state.record(command(9, events()[8]!));
    const rejected = command(9, events()[8]!);
    rejected.eventId = 'other-decision';
    if (rejected.event.type === 'decide') rejected.event.entity.outcome = 'rejected';
    expect(() => second.state.record(rejected)).toThrow('revision conflict');
    expect(second.state.show({ repository: scope.repository, id: 'one' }).history).toHaveLength(9);
  });

  it('rolls back entity, snapshot, history and intent when a write fails mid-transaction', () => {
    const { state, database } = open();
    state.record(command(1, events()[0]!));
    const analyze = {
      ...command(2, { type: 'analyze' }),
      intent: { id: 'intent', kind: 'analysis' as const, payload: {} },
    };
    state.record(analyze);
    state.record(command(3, events()[2]!));
    const generate = {
      ...command(4, { type: 'generate' }),
      intent: { id: 'intent', kind: 'generation' as const, payload: {} },
    };
    expect(() => state.record(generate)).toThrow();
    expect(state.show({ repository: scope.repository, id: 'one' }).state.rev).toBe(3);
    expect(state.show({ repository: scope.repository, id: 'one' }).history).toHaveLength(3);
    database.exec(
      "CREATE TRIGGER fail_candidate BEFORE INSERT ON improvement_candidates BEGIN SELECT RAISE(ABORT, 'injected'); END;",
    );
    state.record(command(4, { type: 'generate' }));
    expect(() => state.record(command(5, events()[4]!))).toThrow('injected');
    expect(state.show({ repository: scope.repository, id: 'one' }).state.rev).toBe(4);
    expect(
      database.prepare('SELECT COUNT(*) AS n FROM improvement_candidates').get(),
    ).toMatchObject({ n: 0 });
  });

  it('rejects predecessor, source and shown version mismatches atomically', () => {
    const { state } = open();
    chain(state, 2);
    const hypothesis = command(3, events()[2]!);
    if (hypothesis.event.type === 'hypothesize') hypothesis.event.entity.problemId = 'other';
    expect(() => state.record(hypothesis)).toThrow('Problem');
    if (hypothesis.event.type === 'hypothesize') {
      hypothesis.event.entity.problemId = 'problem';
      hypothesis.event.entity.sourceRootIds = ['other', 'root-b'];
    }
    expect(() => state.record(hypothesis)).toThrow('source versions');
    expect(state.show({ repository: scope.repository, id: 'one' }).state.rev).toBe(2);
  });

  it('preserves suspension reason, resume source and independent page filters after restart', () => {
    const file = path();
    const first = open(file);
    chain(first.state, 2);
    first.state.record(
      command(3, {
        type: 'wait',
        reason: { code: 'budget', limit: 10, used: 10, requested: 1, scope: 'global', nextAt: 200 },
        nextAt: 200,
      }),
    );
    const second = open(file);
    const page = second.state.list({
      repository: scope.repository,
      reason: 'budget',
      stage: 'waiting',
      limit: 1,
    });
    expect(page.items[0]?.suspended).toMatchObject({
      from: 'analyzing',
      nextAt: 200,
      reason: { code: 'budget' },
    });
    expect(second.state.list({ repository: scope.repository, pipeline: 'other' }).total).toBe(0);
    expect(second.state.record(command(4, { type: 'resume' })).stage).toBe('analyzing');
    expect(second.state.list({ repository: scope.repository, reason: 'budget' }).total).toBe(0);
    expect(() => second.state.list({ repository: scope.repository, limit: 101 })).toThrow('page');
  });

  it('migrates an old database additively and reopens with empty improvement history', () => {
    const file = path();
    const old = new DatabaseSync(file);
    const entityMigration = MIGRATIONS.findIndex((sql) =>
      sql.includes('CREATE TABLE improvements ('),
    );
    for (const sql of MIGRATIONS.slice(0, entityMigration)) old.exec(sql);
    old.exec(`PRAGMA user_version = ${entityMigration}`);
    old.exec("INSERT INTO repositories (path, added_at) VALUES ('/old-project', 1)");
    old.close();
    const first = open(file);
    expect(first.state.list({ repository: '/old-project' }).total).toBe(0);
    expect(
      first.database.prepare('SELECT COUNT(*) AS n FROM improvement_events').get(),
    ).toMatchObject({ n: 0 });
    expect(first.database.prepare('SELECT path FROM repositories').get()).toMatchObject({
      path: '/old-project',
    });
    expect(open(file).state.list({ repository: '/old-project' }).total).toBe(0);
  });
});
