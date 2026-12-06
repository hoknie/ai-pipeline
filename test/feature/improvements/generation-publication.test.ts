import { afterEach, expect, it } from 'vitest';
import { generationFixture, generationSnapshot } from './generation-fixture.ts';
import { GenerationRepository } from '../../../src/feature/improvements/repositories/generation.ts';

const fixtures: ReturnType<typeof generationFixture>[] = [];
function setup() {
  const f = generationFixture();
  fixtures.push(f);
  return f;
}
afterEach(() => fixtures.splice(0).forEach((f) => f.database.close()));

it.each(['pattern', 'other-pattern'])(
  'publishes the same base/diff after reset with historical linkage (%s)',
  async (pattern) => {
    const f = setup();
    const first = f.seed();
    await f.services.generation.dispatch();
    reject(first);
    const rejected = first.current();
    const oldCandidate = rejected.entities.find((entity) => entity.kind === 'candidate')!;
    // Exercise the durable reset boundary without coupling generation to decision controls.
    f.database
      .prepare('INSERT INTO improvement_decision_receipts VALUES (?, ?, ?, ?, ?)')
      .run('reset', 'proposal', 'reset', 'reset-fingerprint', '{}');
    f.database
      .prepare('INSERT INTO improvement_suppression_resets VALUES (?, ?)')
      .run('decision', 'reset');
    const next = f.seed('next', ['a', 'b'], pattern);
    await f.services.generation.dispatch();
    expect(next.current().stage).toBe('candidate');
    const candidate = next.current().entities.find((entity) => entity.kind === 'candidate')!;
    expect(candidate.id).not.toBe(oldCandidate.id);
    expect(candidate.baseDigest).toBe(oldCandidate.baseDigest);
    expect(candidate.diff).toBe(oldCandidate.diff);
    expect(candidate.provenance?.previousDecisions).toEqual(['decision']);
    expect(f.services.generation.get(next.hypothesis.id)).toMatchObject({
      status: 'published',
      candidateId: candidate.id,
      previousDecisions: ['decision'],
    });
    expect(first.current()).toEqual(rejected);
    const repository = new GenerationRepository(f.database);
    expect(repository.suppressions('["/project","build"]', 'pattern')).toEqual([]);
    expect(repository.suppressionHistory('["/project","build"]', 'pattern')).toEqual([
      { decision_id: 'decision', roots: ['a', 'b'] },
    ]);
    expect(
      f.database.prepare('SELECT candidate_id FROM improvement_candidate_fingerprints').all(),
    ).toEqual([{ candidate_id: candidate.id }]);
    const intents = f.database
      .prepare('SELECT record_json FROM improvement_probe_intents')
      .all()
      .map(
        (row) =>
          JSON.parse(row.record_json as string) as { candidateId: string; experimentId: string },
      );
    expect(intents.map((intent) => intent.candidateId)).toEqual([oldCandidate.id, candidate.id]);
    expect(new Set(intents.map((intent) => intent.experimentId)).size).toBe(2);
    // Reset is not a permanent deduplication bypass: the fresh publication is now active.
    const duplicate = f.seed('duplicate', ['a', 'b'], pattern);
    await f.services.generation.dispatch();
    await f.services.generation.dispatch();
    expect(duplicate.current()).toMatchObject({
      stage: 'waiting',
      reason: { code: 'improvements.candidate_duplicate', scope: candidate.id },
    });
    expect(f.database.prepare('SELECT id FROM improvement_probe_intents').all()).toHaveLength(2);
    expect(first.current()).toEqual(rejected);
  },
);

function reject(first: ReturnType<ReturnType<typeof generationFixture>['seed']>) {
  const state = first.current();
  const candidate = state.entities.find((e) => e.kind === 'candidate')!;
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
}

it('checks operation suppression again inside publication after a rejection during materialization', async () => {
  const f = setup();
  const first = f.seed();
  await f.services.generation.dispatch();
  const candidate = first.current().entities.find((entity) => entity.kind === 'candidate') as {
    id: string;
  };
  f.setBase({ version: 'base-2', snapshot: generationSnapshot('different') });
  const next = f.seed('next', ['a', 'b'], 'other-pattern');
  const materialize = f.preparation.materialize;
  f.preparation.materialize = async (...args) => {
    reject(first);
    return materialize(...args);
  };
  await f.services.generation.dispatch();
  expect(next.current()).toMatchObject({
    stage: 'failed',
    reason: { code: 'improvements.candidate_suppressed' },
  });
  expect(next.current().entities.some((e) => e.kind === 'candidate')).toBe(false);
  expect(f.services.generation.get(next.hypothesis.id)).toMatchObject({
    status: 'suppressed',
    previousDecisions: ['decision'],
  });
  expect(f.database.prepare('SELECT * FROM improvement_candidate_sources').all()).toHaveLength(1);
  // The suppressed publication wrote no probe intention of its own: the rejected
  // improvement's plan stays the only one.
  const intentIds = f.database
    .prepare('SELECT id FROM improvement_probe_intents')
    .all()
    .map((row) => row.id as string);
  expect(intentIds).toHaveLength(1);
  expect(intentIds[0]).toBe(`probe:${candidate.id}`);
});

it('writes one probe intention in the publication transaction; duplicates and suppressions write none', async () => {
  const f = setup();
  const first = f.seed();
  await f.services.generation.dispatch();
  const intents = f.database.prepare('SELECT id FROM improvement_probe_intents').all();
  const candidate = first.current().entities.find((entity) => entity.kind === 'candidate') as {
    id: string;
  };
  expect(intents).toHaveLength(1);
  expect(intents[0]).toEqual({
    id: `probe:${candidate.id}`,
  });
  // The experiment id is bound once: deterministic from the intention, no second draw.
  const stored = JSON.parse(
    (
      f.database.prepare('SELECT record_json FROM improvement_probe_intents').get() as {
        record_json: string;
      }
    ).record_json,
  ) as { experimentId: string; status: string };
  expect(stored.experimentId).toMatch(/^pr[0-9a-f]{12}$/);
  expect(stored.status).toBe('planned');
  // A duplicate publication (the same snapshots are already published) waits and writes no
  // intention of its own: only a fresh publication links a candidate to a plan.
  const next = f.seed('next', ['a', 'b'], 'other-pattern');
  await f.services.generation.dispatch();
  expect(next.current()).toMatchObject({
    stage: 'waiting',
    reason: { code: 'improvements.candidate_duplicate' },
  });
  expect(
    f.database
      .prepare('SELECT id FROM improvement_probe_intents')
      .all()
      .map((row) => row.id),
  ).toEqual([`probe:${candidate.id}`]);
});

it('does not treat a prepared intent UPDATE failure as a rejected operation', async () => {
  const f = setup();
  const first = f.seed();
  f.database.exec(`CREATE TRIGGER intent_failure BEFORE UPDATE ON improvement_generation_intents
    WHEN json_extract(NEW.record_json, '$.status') = 'prepared' AND json_extract(NEW.record_json, '$.operation') IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'intent write failed'); END`);
  await expect(f.services.generation.dispatch()).rejects.toThrow('intent write failed');
  expect(first.current().stage).toBe('generating');
  expect(f.database.prepare('SELECT * FROM improvement_candidate_suppressions').all()).toHaveLength(
    0,
  );
  expect(f.services.generation.get(first.hypothesis.id)?.status).toBe('prepared');
  f.database.exec('DROP TRIGGER intent_failure');
  await f.services.generation.dispatch();
  expect(first.current().stage).toBe('candidate');
  expect(f.generate).toHaveBeenCalledTimes(1);
});

it.each(['before generation', 'during materialization'])(
  'retries historical suppression INSERT failure %s without refusing the current intent',
  async (phase) => {
    const f = setup();
    const first = f.seed();
    await f.services.generation.dispatch();
    f.setBase({ version: 'base-2', snapshot: generationSnapshot('different') });
    const next = f.seed('next', ['a', 'b', 'c', 'd'], 'other-pattern');
    f.database
      .exec(`CREATE TRIGGER suppression_failure BEFORE INSERT ON improvement_candidate_suppressions
      WHEN NEW.decision_id = 'decision'
      BEGIN SELECT RAISE(ABORT, 'historical decision write failed'); END`);
    const materialize = f.preparation.materialize;
    if (phase === 'before generation') reject(first);
    else
      f.preparation.materialize = async (...args) => {
        reject(first);
        return materialize(...args);
      };
    await expect(f.services.generation.dispatch()).rejects.toThrow(
      'historical decision write failed',
    );
    expect(next.current().stage).toBe('generating');
    expect(next.current().entities.some((e) => e.kind === 'candidate')).toBe(false);
    expect(f.services.generation.get(next.hypothesis.id)?.status).not.toBe('failed');
    expect(f.database.prepare('SELECT * FROM improvement_candidate_suppressions').all()).toEqual(
      [],
    );
    expect(f.generate).toHaveBeenCalledTimes(phase === 'before generation' ? 1 : 2);
    f.database.exec('DROP TRIGGER suppression_failure');
    f.preparation.materialize = materialize;
    await f.services.generation.dispatch();
    expect(next.current().stage).toBe('candidate');
    expect(f.services.generation.get(next.hypothesis.id)).toMatchObject({
      status: 'published',
      previousDecisions: ['decision'],
    });
    expect(f.generate).toHaveBeenCalledTimes(2);
    expect(
      f.database.prepare('SELECT decision_id FROM improvement_candidate_suppressions').all(),
    ).toEqual([{ decision_id: 'decision' }]);
  },
);

it('does not count uncited historical roots toward substantial new evidence', async () => {
  const f = setup();
  const first = f.seed();
  await f.services.generation.dispatch();
  reject(first);
  // Mimic a validated evidence subset within a wider immutable Problem.
  const seed = f.seed('next', ['a', 'b', 'c', 'd']);
  const state = seed.current();
  const hypothesis = state.entities.find((e) => e.kind === 'hypothesis')!;
  hypothesis.sourceIds = ['event:a', 'event:b'];
  hypothesis.evidenceRootIds = ['a', 'b'];
  f.database
    .prepare('UPDATE improvements SET state_json = ? WHERE id = ?')
    .run(JSON.stringify(state), state.id);
  await f.services.generation.dispatch();
  expect(seed.current().reason?.code).toBe('improvements.candidate_suppressed');
  expect(f.generate).toHaveBeenCalledTimes(1);
});
