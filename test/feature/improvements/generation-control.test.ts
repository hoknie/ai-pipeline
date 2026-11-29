import { afterEach, expect, it } from 'vitest';
import { generationFixture } from './generation-fixture.ts';

const fixtures: ReturnType<typeof generationFixture>[] = [];
const setup = () => {
  const fixture = generationFixture();
  fixtures.push(fixture);
  return fixture;
};
afterEach(() => fixtures.splice(0).forEach((fixture) => fixture.database.close()));

it('resumes discovery stopped before dispatch without marking the baseline stale', async () => {
  const f = setup();
  const seeded = f.seed();
  const controller = new AbortController();
  controller.abort();
  await f.services.generation.dispatch(controller.signal);
  expect(seeded.current().stage).toBe('generating');
  expect(f.generate).not.toHaveBeenCalled();
  await f.services.generation.dispatch();
  expect(seeded.current().stage).toBe('candidate');
  expect(f.generate).toHaveBeenCalledTimes(1);
});

it('defers publication when discovery stops during materialization and reuses the paid output', async () => {
  const f = setup();
  const seeded = f.seed();
  const controller = new AbortController();
  const materialize = f.preparation.materialize;
  f.preparation.materialize = async (...args) => {
    const snapshot = await materialize(...args);
    controller.abort();
    return snapshot;
  };
  await f.services.generation.dispatch(controller.signal);
  expect(seeded.current().stage).toBe('generating');
  expect(f.services.generation.get(seeded.hypothesis.id)?.status).toBe('prepared');
  expect(f.database.prepare('SELECT * FROM improvement_candidate_fingerprints').all()).toHaveLength(
    0,
  );
  f.preparation.materialize = materialize;
  await f.services.generation.dispatch();
  expect(seeded.current().stage).toBe('candidate');
  expect(f.generate).toHaveBeenCalledTimes(1);
});

it.each(['improvements.change_not_allowed', 'improvements.model_unavailable'])(
  'records the denied preparation reason %s without invoking the generator',
  async (reason) => {
    const f = setup();
    const seeded = f.seed();
    f.preparation.policy = () => ({ revision: 'policy', allowed: false, reason, minRoots: 2 });
    await f.services.generation.dispatch();
    expect(seeded.current()).toMatchObject({ stage: 'failed', reason: { code: reason } });
    expect(f.generate).not.toHaveBeenCalled();
  },
);

it('checks revision drift even when the replacement policy denies generation', async () => {
  const f = setup();
  const seeded = f.seed();
  f.setRevision('new-policy');
  f.preparation.policy = () => ({ revision: 'new-policy', allowed: false, minRoots: 2 });
  await f.services.generation.dispatch();
  expect(seeded.current()).toMatchObject({
    stage: 'stale',
    reason: { code: 'improvements.generation_policy_stale' },
  });
  expect(f.generate).not.toHaveBeenCalled();
});
