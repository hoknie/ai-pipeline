import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { generationFixture, generationSnapshot } from './generation-fixture.ts';
import { GenerationRepository } from '../../../src/feature/improvements/repositories/generation.ts';
import { verifyCandidateSnapshots } from '../../../src/feature/improvements/services/generation/snapshots.ts';

const fixtures: ReturnType<typeof generationFixture>[] = [];
const setup = () => {
  const fixture = generationFixture();
  fixtures.push(fixture);
  return fixture;
};
afterEach(() => fixtures.splice(0).forEach((fixture) => fixture.database.close()));

it('consumes the durable handoff once, stores replayable snapshots and never starts probes', async () => {
  const f = setup();
  const seeded = f.seed();
  await Promise.all([f.services.generation.dispatch(), f.services.generation.dispatch()]);
  await f.services.generation.dispatch();
  expect(f.generate).toHaveBeenCalledTimes(1);
  expect(seeded.current().stage, JSON.stringify(seeded.current().reason)).toBe('candidate');
  const candidate = seeded.current().entities.find((entity) => entity.kind === 'candidate')!;
  verifyCandidateSnapshots(candidate);
  expect(candidate.provenance).toMatchObject({
    target: seeded.hypothesis.target,
    evidence: ['event:a', 'event:b'],
    generator: { attempt: 1, model: 'fake' },
  });
  expect(
    f.services.agentBudget
      .reservations('/project', `prepare:${seeded.hypothesis.id}`)
      .every((reservation) => reservation.stage === 'generation'),
  ).toBe(true);
  expect(seeded.current().entities.some((entity) => entity.kind === 'experiment')).toBe(false);
  expect(f.services.agentBudget.reservations('/project', 'one')).toMatchObject([
    { stage: 'generation', measured: 0.1, measuredTokens: 10 },
  ]);
});

it.each([
  { schemaVersion: 2, operation: { kind: 'additional_prompt', text: 'new' } },
  { schemaVersion: 1, operation: { kind: 'model', model: 'other' } },
  { schemaVersion: 1, operation: { kind: 'additional_prompt', text: 'new', permissions: 'admin' } },
  { schemaVersion: 1, operation: { kind: 'skill_reference', skill: 'unknown' } },
])('never publishes invalid or mismatched output %j', async (response) => {
  const f = setup();
  const seeded = f.seed();
  f.generate.mockResolvedValue({ response, cost: 0.1, tokens: 10 });
  await f.services.generation.dispatch();
  expect(seeded.current().stage).toBe('failed');
  expect(seeded.current().entities.some((entity) => entity.kind === 'candidate')).toBe(false);
  await f.services.generation.dispatch();
  expect(f.generate).toHaveBeenCalledTimes(1);
});

it.each(['off', 'proposals'] as const)(
  'does not call under %s and refuses publication if it changes in flight',
  async (mode) => {
    const f = setup();
    const refused = f.seed();
    f.setMode(mode);
    await f.services.generation.dispatch();
    expect(f.generate).not.toHaveBeenCalled();
    expect(refused.current()).toMatchObject({
      stage: 'failed',
      reason: { code: 'improvements.generation_not_allowed' },
    });
    f.setMode('automatic_probes');
    const seeded = f.seed('during');
    f.generate.mockImplementation(async () => {
      f.setMode(mode);
      return {
        response: { schemaVersion: 1, operation: { kind: 'additional_prompt', text: 'new' } },
        cost: 0.1,
        tokens: 10,
      };
    });
    await f.services.generation.dispatch();
    expect(seeded.current().stage).toBe('stale');
  },
);

it('freezes the first baseline and rejects drift before dispatch and after a paid response', async () => {
  const f = setup();
  const before = f.seed();
  f.setBase({ version: 'base-2', snapshot: '{"prompt":"changed"}' });
  await f.services.generation.dispatch();
  expect(f.generate).not.toHaveBeenCalled();
  expect(before.current().stage).toBe('stale');
  const during = f.seed('two');
  f.generate.mockImplementation(async () => {
    f.setBase({ version: 'base-3', snapshot: '{"prompt":"changed again"}' });
    return {
      response: { schemaVersion: 1, operation: { kind: 'additional_prompt', text: 'new' } },
      cost: 0.1,
      tokens: 10,
    };
  });
  await f.services.generation.dispatch();
  expect(during.current().stage).toBe('stale');
  expect(f.services.generation.get(during.hypothesis.id)?.base.version).toBe('base-2');
});

it('does not publish after cancellation or a policy revision changes while generating', async () => {
  const f = setup();
  const seeded = f.seed();
  f.generate.mockImplementation(async () => {
    seeded.record(4, { type: 'cancel', reason: { code: 'operator' } });
    return {
      response: { schemaVersion: 1, operation: { kind: 'additional_prompt', text: 'new' } },
      cost: 0.1,
      tokens: 10,
    };
  });
  await f.services.generation.dispatch();
  expect(seeded.current().stage).toBe('cancelled');
  const other = f.seed('other');
  f.generate.mockImplementation(async () => {
    f.setRevision('new-policy');
    return {
      response: { schemaVersion: 1, operation: { kind: 'additional_prompt', text: 'new' } },
      cost: 0.1,
      tokens: 10,
    };
  });
  await f.services.generation.dispatch();
  expect(other.current().stage).toBe('stale');
});

it('deduplicates an identical diff from different hypotheses and preserves both source links', async () => {
  const f = setup();
  const first = f.seed();
  const second = f.seed('two');
  await f.services.generation.dispatch();
  expect(first.current().stage, JSON.stringify(first.current().reason)).toBe('candidate');
  expect(second.current().stage).toBe('waiting');
  expect(f.database.prepare('SELECT * FROM improvement_candidate_fingerprints').all()).toHaveLength(
    1,
  );
  expect(f.database.prepare('SELECT * FROM improvement_candidate_sources').all()).toHaveLength(2);
  expect(f.services.generation.get(second.hypothesis.id)).toMatchObject({ status: 'duplicate' });
});

it.each([false, true])(
  'requires a full new threshold after rejection (changed base: %s)',
  async (changeBase) => {
    const f = setup();
    const first = f.seed();
    await f.services.generation.dispatch();
    const state = first.current();
    const candidate = state.entities.find((entity) => entity.kind === 'candidate')!;
    // Exercise the real immutable decision path; these are state facts, not executor calls.
    const version = {
      repository: state.repository,
      pipeline: state.pipeline,
      improvementId: state.id,
      policyRevision: state.policyRevision,
      sourceVersions: candidate.sourceVersions,
      sourceRootIds: candidate.sourceRootIds,
    };
    first.record(5, {
      type: 'probe',
      entity: {
        ...version,
        kind: 'experiment',
        id: 'experiment',
        rev: 6,
        candidateId: candidate.id,
        sourceRootId: 'a',
        runExperimentId: 'trial',
        admissionId: 'admission',
      },
    });
    first.record(6, { type: 'evaluate', outcome: 'positive', comparisonRef: 'comparison' });
    first.record(7, {
      type: 'propose',
      entity: {
        ...version,
        kind: 'proposal',
        id: 'proposal',
        rev: 8,
        experimentId: 'experiment',
        comparisonRef: 'comparison',
        recommendation: 'positive',
      },
    });
    first.record(8, {
      type: 'decide',
      entity: {
        ...version,
        kind: 'decision',
        id: 'decision',
        rev: 9,
        proposalId: 'proposal',
        outcome: 'rejected',
        actor: 'operator',
        at: 100,
        shownDigest: candidate.resultDigest,
        shownRevision: 8,
      },
    });
    if (changeBase) {
      f.setBase({ version: 'changed-base', snapshot: generationSnapshot('different') });
    }
    const insufficient = f.seed('two', ['b', 'c']);
    await f.services.generation.dispatch();
    expect(insufficient.current().reason?.code).toBe('improvements.candidate_suppressed');
    expect(f.generate).toHaveBeenCalledTimes(1);
    const otherPattern = f.seed('different-pattern', ['a', 'b'], 'other-pattern');
    await f.services.generation.dispatch();
    expect(otherPattern.current().reason?.code).toBe('improvements.candidate_suppressed');
    expect(otherPattern.current().entities.some((entity) => entity.kind === 'candidate')).toBe(
      false,
    );
    const fresh = f.seed('three', ['c', 'd']);
    await f.services.generation.dispatch();
    expect(fresh.current().stage).toBe('candidate');
    expect(first.current().stage).toBe('rejected');
    if (!changeBase) {
      const next = fresh.current().entities.find((entity) => entity.kind === 'candidate')!;
      expect(next.baseDigest).toBe(candidate.baseDigest);
      expect(next.resultDigest).toBe(candidate.resultDigest);
      expect(
        f.database.prepare('SELECT * FROM improvement_candidate_fingerprints').all(),
      ).toHaveLength(1);
    }
    expect(f.services.generation.get(fresh.hypothesis.id)?.previousDecisions).toEqual(['decision']);
    expect(
      new GenerationRepository(f.database).suppressions('["/project","build"]', 'pattern'),
    ).toHaveLength(1);
  },
);

it('rolls back candidate, fingerprint and sources together when publication cannot finish', async () => {
  const f = setup();
  const seeded = f.seed();
  f.database.exec(`CREATE TRIGGER publication_failure BEFORE INSERT ON improvement_candidate_sources
    BEGIN SELECT RAISE(ABORT, 'publication failed'); END`);
  await expect(f.services.generation.dispatch()).rejects.toThrow('publication failed');
  expect(seeded.current().stage).toBe('generating');
  for (const table of [
    'improvement_candidates',
    'improvement_candidate_fingerprints',
    'improvement_candidate_sources',
  ])
    expect(f.database.prepare(`SELECT * FROM ${table}`).all()).toHaveLength(0);
  expect(f.services.agentBudget.reservations('/project', 'one')).toMatchObject([
    { stage: 'generation', measured: 0.1 },
  ]);
  expect(f.database.prepare('SELECT * FROM improvement_candidate_suppressions').all()).toHaveLength(
    0,
  );
  f.database.exec('DROP TRIGGER publication_failure');
  await f.services.generation.dispatch();
  expect(seeded.current().stage).toBe('candidate');
  expect(f.generate).toHaveBeenCalledTimes(1);
});

it('allows two handlers to share a live intent without stealing dispatch or duplicating publication', async () => {
  const f = setup();
  const seeded = f.seed();
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.generate.mockImplementation(async () => {
    entered();
    await gate;
    return {
      response: {
        schemaVersion: 1,
        operation: { kind: 'additional_prompt', text: 'Check assertions' },
      },
      cost: 0.1,
      tokens: 10,
    };
  });
  const first = f.services.generation.dispatch();
  await started;
  const other = generationFixture(f.database);
  await other.services.generation.dispatch();
  expect(seeded.current().stage).toBe('generating');
  expect(other.generate).not.toHaveBeenCalled();
  release();
  await first;
  await other.services.generation.dispatch();
  expect(seeded.current().stage).toBe('candidate');
  expect(f.database.prepare('SELECT * FROM improvement_candidate_fingerprints').all()).toHaveLength(
    1,
  );
});

it('persists validation refusal suppression and its concrete reason across handlers', async () => {
  const f = setup();
  const first = f.seed();
  f.preparation.materialize = () => {
    throw new Error('unsafe instruction would bypass review');
  };
  await f.services.generation.dispatch();
  expect(f.services.generation.get(first.hypothesis.id)).toMatchObject({
    status: 'failed',
    detail: 'unsafe instruction would bypass review',
  });
  const other = generationFixture(f.database);
  const repeated = other.seed('rephrased');
  await other.services.generation.dispatch();
  expect(other.generate).not.toHaveBeenCalled();
  expect(repeated.current().reason?.code).toBe('improvements.candidate_suppressed');
});

it('reopens after a crash between paid output and publication and reuses the saved output', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aip-candidate-recovery-'));
  const path = join(directory, 'state.db');
  let database = new Database(path);
  try {
    const first = generationFixture(database);
    first.seed();
    const record = first.services.state.record.bind(first.services.state);
    const spy = vi.spyOn(first.services.state, 'record').mockImplementation((command, write) => {
      if (command.event.type === 'candidate' || command.event.type === 'fail')
        throw new Error('crash before publication');
      return record(command, write);
    });
    await expect(first.services.generation.dispatch()).rejects.toThrow('crash before publication');
    expect(first.generate).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    database.close();
    database = new Database(path);
    const reopened = generationFixture(database);
    reopened.services.generation.recover();
    await reopened.services.generation.dispatch();
    expect(reopened.generate).not.toHaveBeenCalled();
    expect(reopened.services.state.show({ repository: '/project', id: 'one' }).state.stage).toBe(
      'candidate',
    );
    expect(database.prepare('SELECT * FROM improvement_candidate_sources').all()).toHaveLength(1);
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
