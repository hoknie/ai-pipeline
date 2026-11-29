import { afterEach, expect, it } from 'vitest';
import { generationFixture, generationSnapshot } from './generation-fixture.ts';

const fixtures: ReturnType<typeof generationFixture>[] = [];
function setup() {
  const f = generationFixture();
  fixtures.push(f);
  return f;
}
afterEach(() => fixtures.splice(0).forEach((f) => f.database.close()));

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
