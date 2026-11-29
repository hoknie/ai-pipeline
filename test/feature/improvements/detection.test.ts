import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { MIGRATIONS } from '../../../src/platform/sqlite/migrations.ts';
import { DetectionRepository } from '../../../src/feature/improvements/repositories/detection.ts';
import { DetectionService } from '../../../src/feature/improvements/services/detection.ts';
import type {
  TerminalFact,
  DetectionPolicy,
} from '../../../src/feature/improvements/types/detection.ts';

const databases: Database[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
const policy: DetectionPolicy = {
  repository: '/project',
  pipeline: 'build',
  windowMs: 100,
  threshold: 2,
  cooldownMs: 20,
};
function fact(id: string, changes: Partial<TerminalFact> = {}): TerminalFact {
  return {
    id,
    rootId: id,
    repository: '/project',
    pipeline: 'build',
    step: 'review',
    origin: 'ordinary',
    reason: 'review_return',
    at: 95,
    evidenceRef: `event:${id}`,
    ...changes,
  };
}
function path(): string {
  const directory = mkdtempSync(join(tmpdir(), 'aip-detection-'));
  directories.push(directory);
  return join(directory, 'state.db');
}
function open(file = ':memory:') {
  const database = new Database(file);
  databases.push(database);
  let now = 100;
  const service = new DetectionService({
    database,
    repository: new DetectionRepository(database),
    now: () => now,
  });
  return {
    database,
    service,
    time: (at: number) => {
      now = at;
    },
    record: (facts: TerminalFact[], watermark = 1, stream = 'runs') =>
      service.recordTerminal({ facts, watermark, stream }),
  };
}

describe('durable detection facts', () => {
  it('migrates an older database additively and retains its data', () => {
    const file = path();
    const old = new DatabaseSync(file);
    for (const sql of MIGRATIONS.slice(0, 62)) old.exec(sql);
    old.exec('PRAGMA user_version = 62');
    old.exec("INSERT INTO repositories(path, added_at) VALUES ('/old', 1)");
    old.close();
    const { database, service } = open(file);
    expect(database.prepare('SELECT path FROM repositories').get()).toMatchObject({ path: '/old' });
    expect(service.watermark('runs')).toBeUndefined();
    expect(service.selectPatterns(policy)).toEqual([]);
  });
  it('deduplicates replay and rolls back the whole page and watermark on identity conflict', () => {
    const { service, record } = open();
    expect(record([fact('a')], 7)).toEqual({ inserted: 1, watermark: 7 });
    expect(record([fact('a')], 7)).toEqual({ inserted: 0, watermark: 7 });
    expect(() => record([fact('b'), fact('a', { rootId: 'changed' })], 8)).toThrow(
      'identity conflict',
    );
    expect(service.watermark('runs')).toBe(7);
    expect(service.selectPatterns(policy)[0]?.sourceRootIds).toEqual(['a']);
    expect(record([fact('b')], 8).inserted).toBe(1);
    expect(record([], 2).watermark).toBe(8);
  });
  it('rolls back facts when the watermark write fails', () => {
    const { database, record, service } = open();
    database.exec(
      "CREATE TRIGGER fail_watermark BEFORE INSERT ON improvement_detection_watermarks BEGIN SELECT RAISE(ABORT, 'injected'); END;",
    );
    expect(() => record([fact('a')])).toThrow('injected');
    expect(service.selectPatterns(policy)).toEqual([]);
    expect(service.watermark('runs')).toBeUndefined();
  });
  it('retains late delivery evidence in an independent cursor and reopens without replay', () => {
    const file = path();
    const first = open(file);
    first.record([fact('a')], 100);
    first.record([fact('late', { reason: 'apply_conflict', at: 20 })], 1, 'delivery');
    const second = open(file);
    expect(second.service.watermark('runs')).toBe(100);
    expect(second.service.watermark('delivery')).toBe(1);
    expect(
      second.record([fact('late', { reason: 'apply_conflict', at: 20 })], 1, 'delivery').inserted,
    ).toBe(0);
    expect(
      second.service.selectPatterns(policy).find((p) => p.reason === 'apply_conflict')
        ?.sourceRootIds,
    ).toEqual(['late']);
  });
});

describe('independent pattern selection', () => {
  it('shows one of two for one event and ten events from the same root', () => {
    const { record, service } = open();
    record([fact('a')]);
    expect(service.selectPatterns(policy)[0]).toMatchObject({
      status: 'insufficient_roots',
      threshold: 2,
      sourceRootIds: ['a'],
    });
    record(
      Array.from({ length: 10 }, (_, i) => fact(`repeat-${i}`, { rootId: 'a' })),
      2,
    );
    expect(service.selectPatterns(policy)[0]?.sourceRootIds).toEqual(['a']);
    record([fact('b')], 3);
    expect(service.selectPatterns(policy)[0]?.status).toBe('eligible');
  });
  it('uses (now-window, now], exact scope and normalization version', () => {
    const { record, service } = open();
    record([
      fact('a'),
      fact('lower', { at: 0 }),
      fact('future', { at: 101 }),
      fact('upper', { at: 100 }),
      fact('other-repo', { repository: '/other' }),
      fact('other-pipeline', { pipeline: 'other' }),
      fact('other-step', { step: 'implement' }),
      fact('other-version', { normalizationVersion: 2 }),
    ]);
    const patterns = service.selectPatterns(policy);
    expect(patterns).toHaveLength(3);
    expect(patterns.find((p) => p.status === 'eligible')?.sourceRootIds).toEqual(['a', 'upper']);
    expect(service.selectPatterns({ ...policy, pipeline: undefined })).toHaveLength(4);
  });
  it.each(['probe', 'research', 'repair', 'experiment', 'unknown'] as const)(
    'does not transfer %s votes to an ordinary root',
    (origin) => {
      const { record, service } = open();
      record([fact('a'), fact('excluded', { origin, rootId: 'ordinary-parent' })]);
      expect(service.selectPatterns(policy)[0]?.sourceRootIds).toEqual(['a']);
    },
  );
  it.each(['infrastructure', 'unknown'] as const)('does not count %s causes', (reason) => {
    const { record, service } = open();
    record([fact('a'), fact('excluded', { reason })]);
    expect(service.selectPatterns(policy)).toHaveLength(1);
    expect(service.selectPatterns(policy)[0]?.status).toBe('insufficient_roots');
  });
});

describe('durable admission and rejection', () => {
  it('does not reuse moved claim identities when a new project occupies the old path', () => {
    const { service, record, database } = open();
    record([fact('a'), fact('b')]);
    const key = service.selectPatterns(policy)[0]!.patternKey;
    const first = service.claim(key, policy)!;
    const movedKey = key.replace('/project', '/moved');
    const moved = {
      ...first,
      patternKey: movedKey,
      snapshot: { ...first.snapshot, patternKey: movedKey, repository: '/moved' },
    };
    database
      .prepare(
        'UPDATE improvement_detection_claims SET pattern_key = ?, claim_json = ? WHERE id = ?',
      )
      .run(movedKey, JSON.stringify(moved), first.id);
    database.prepare('DELETE FROM improvement_detection_patterns WHERE pattern_key = ?').run(key);
    const second = service.claim(key, policy)!;
    expect(second.id).not.toBe(first.id);
    expect(service.claims()).toHaveLength(2);
    expect(new DetectionRepository(database).claim(first.id)).toEqual(moved);
    expect(() => new DetectionRepository(database).writeClaim(first)).toThrow('identity conflict');
    expect(new DetectionRepository(database).claim(first.id)).toEqual(moved);
  });
  it('exposes an input-limit reason before consuming roots for an unsupported threshold', () => {
    const { service, record } = open();
    record(Array.from({ length: 101 }, (_, i) => fact(`root-${i}`)));
    const oversized = { ...policy, threshold: 101 };
    const pattern = service.selectPatterns(oversized)[0]!;
    expect(pattern.status).toBe('input_limit');
    expect(service.claim(pattern.patternKey, oversized)).toBeUndefined();
    expect(service.claims()).toEqual([]);
    expect(service.selectPatterns(policy)[0]?.newRootIds).toHaveLength(101);
  });
  it('bounds before consuming roots, prioritizes fresh roots, and orders generations numerically', () => {
    const { service, record, time, database } = open();
    const roots = Array.from({ length: 105 }, (_, i) => fact(`old-${String(i).padStart(3, '0')}`));
    record(roots);
    const key = service.selectPatterns(policy)[0]!.patternKey;
    const first = service.claim(key, policy)!;
    expect(first.snapshot.sourceRootIds).toHaveLength(100);
    expect(service.selectPatterns(policy)[0]?.newRootIds).toHaveLength(5);
    time(120);
    const second = service.claim(key, policy)!;
    expect(second.snapshot.newRootIds).toHaveLength(5);
    expect(second.snapshot.facts.slice(0, 5).map((fact) => fact.rootId)).toEqual(
      second.snapshot.newRootIds,
    );
    const repository = new DetectionRepository(database);
    repository.writeClaim({ ...first, id: JSON.stringify([key, 10]) });
    repository.writeClaim({ ...first, id: JSON.stringify(['zzz-historical-path-key', 3]) });
    expect(service.claims().map((claim) => JSON.parse(claim.id)[1])).toEqual([1, 2, 3, 10]);
    service.updateClaim(first.id, 'claimed', { status: 'sent', reason: 'temporary' });
    service.updateClaim(first.id, 'sent', { status: 'completed' });
    expect(service.claims()[0]?.reason).toBeUndefined();
  });
  it('rolls back root-use and cooldown when claim persistence fails', () => {
    const { service, record, database } = open();
    record([fact('a'), fact('b')]);
    const key = service.selectPatterns(policy)[0]!.patternKey;
    database.exec(
      "CREATE TRIGGER fail_claim BEFORE INSERT ON improvement_detection_claims BEGIN SELECT RAISE(ABORT, 'injected'); END;",
    );
    expect(() => service.claim(key, policy)).toThrow('injected');
    expect(service.selectPatterns(policy)[0]).toMatchObject({
      status: 'eligible',
      cooldownUntil: 0,
    });
    expect(service.claims()).toEqual([]);
    database.exec('DROP TRIGGER fail_claim');
    expect(service.claim(key, policy)).toBeDefined();
  });
  it('admits one concurrent claimant across connections, persists snapshot and cooldown', () => {
    const file = path();
    const first = open(file);
    first.record([fact('a'), fact('b')]);
    const second = open(file);
    const key = first.service.selectPatterns(policy)[0]!.patternKey;
    const claim = first.service.claim(key, policy)!;
    expect(second.service.claim(key, policy)).toBeUndefined();
    second.record([fact('c')], 2);
    expect(second.service.claims()[0]?.snapshot.sourceRootIds).toEqual(['a', 'b']);
    expect(second.service.selectPatterns(policy)[0]?.status).toBe('cooldown');
    second.time(120);
    expect(second.service.claim(key, policy)?.snapshot.sourceRootIds).toEqual(['a', 'b', 'c']);
    expect(open(file).service.claims()).toHaveLength(2);
    expect(claim.cooldownUntil).toBe(120);
  });
  it('does not admit the same roots after cooldown, including repeated events', () => {
    const { service, record, time } = open();
    record([fact('a'), fact('b')]);
    const key = service.selectPatterns(policy)[0]!.patternKey;
    service.claim(key, policy);
    time(120);
    record([fact('again', { rootId: 'a', at: 120 })], 2);
    expect(service.selectPatterns(policy)[0]?.status).toBe('no_new_roots');
    expect(service.claim(key, policy)).toBeUndefined();
  });
  it('keeps rejected roots outside the window and requires a full fresh threshold after restart', () => {
    const file = path();
    const first = open(file);
    first.record([fact('a'), fact('b')]);
    const key = first.service.selectPatterns(policy)[0]!.patternKey;
    first.service.reject(first.service.claim(key, policy)!.id, 'not actionable');
    const second = open(file);
    second.time(220);
    second.record(
      [
        fact('a-new', { rootId: 'a', at: 220 }),
        fact('b-new', { rootId: 'b', at: 220 }),
        fact('c', { at: 220 }),
      ],
      2,
    );
    expect(second.service.selectPatterns(policy)[0]?.status).toBe('rejected');
    expect(second.service.claim(key, policy)).toBeUndefined();
    second.record([fact('d', { at: 220 })], 3);
    expect(second.service.claim(key, policy)?.snapshot.newRootIds).toEqual(['c', 'd']);
  });
  it('audits explicit reset without bypassing cooldown', () => {
    const { service, record, time, database } = open();
    record([fact('a'), fact('b')]);
    const key = service.selectPatterns(policy)[0]!.patternKey;
    service.reject(service.claim(key, policy)!.id, 'rejected');
    expect(() => service.resetRejection(key, { actor: '', reason: 'retry' })).toThrow('audit');
    service.resetRejection(key, { actor: 'operator', reason: 'corrected diagnosis' });
    expect(service.claim(key, policy)).toBeUndefined();
    expect(
      database.prepare('SELECT actor, reason FROM improvement_detection_resets').get(),
    ).toMatchObject({ actor: 'operator', reason: 'corrected diagnosis' });
    time(120);
    expect(service.claim(key, policy)).toBeUndefined();
    record([fact('c', { at: 120 })], 2);
    expect(service.claim(key, policy)).toBeDefined();
  });
  it('CAS-persistently marks sent and records result, never granting a second send', () => {
    const file = path();
    const first = open(file);
    first.record([fact('a'), fact('b')]);
    const id = first.service.claim(first.service.selectPatterns(policy)[0]!.patternKey, policy)!.id;
    expect(first.service.updateClaim(id, 'claimed', { status: 'sent' })).toBeDefined();
    const second = open(file);
    expect(second.service.updateClaim(id, 'claimed', { status: 'sent' })).toBeUndefined();
    expect(
      second.service.updateClaim(id, 'sent', { status: 'completed', result: { hypothesisId: 'h' } })
        ?.result,
    ).toEqual({ hypothesisId: 'h' });
    expect(open(file).service.claims()[0]?.status).toBe('completed');
  });
});
