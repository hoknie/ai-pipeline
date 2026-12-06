import { afterEach, expect, it } from 'vitest';
import { ProbeBackfillRepository } from '../../../src/feature/improvements/repositories/probe-backfill.ts';
import { ProbeIntentsRepository } from '../../../src/feature/improvements/repositories/probe-intents.ts';
import { ProbeBackfillService } from '../../../src/feature/improvements/services/automation/backfill.ts';
import { generationFixture } from './generation-fixture.ts';

const fixtures: ReturnType<typeof generationFixture>[] = [];
afterEach(() => fixtures.splice(0).forEach((f) => f.database.close()));

it('service reconstruction backfills a published pre-upgrade candidate without regenerating it', async () => {
  const f = generationFixture();
  fixtures.push(f);
  const seeded = f.seed();
  await f.services.generation.dispatch();
  const before = seeded.current();
  f.database.exec('DELETE FROM improvement_probe_intents');
  const restored = generationFixture(f.database);
  expect(
    restored.services.state.show({ repository: before.repository, id: before.id }).state,
  ).toEqual(before);
  const intents = new ProbeIntentsRepository(f.database);
  expect(intents.byImprovement(before.id)).toEqual([
    expect.objectContaining({ status: 'planned', plan: null }),
  ]);
  expect(restored.generate).not.toHaveBeenCalled();
  expect(f.database.prepare('SELECT * FROM probe_admissions').all()).toEqual([]);
});

it.each(['candidate', 'paused', 'cancelled'] as const)(
  'recovers a legacy %s candidate once without spend or changing its snapshots',
  async (stage) => {
    const f = generationFixture();
    fixtures.push(f);
    const seeded = f.seed();
    await f.services.generation.dispatch();
    const state = seeded.current();
    if (stage !== 'candidate')
      seeded.record(state.rev, {
        type: stage === 'paused' ? 'pause' : 'cancel',
        reason: { code: 'operator' },
      });
    const before = seeded.current();
    f.database.exec('DELETE FROM improvement_probe_intents');
    const intents = new ProbeIntentsRepository(f.database);
    const backfill = new ProbeBackfillService(new ProbeBackfillRepository(f.database), intents);
    expect(backfill.recover()).toBe(1);
    expect(backfill.recover()).toBe(0);
    expect(seeded.current()).toEqual(before);
    expect(intents.byImprovement(state.id)).toEqual([
      expect.objectContaining({
        status: stage === 'cancelled' ? 'cancelled' : 'planned',
        reason:
          stage === 'cancelled'
            ? 'recovery_skipped:cancelled'
            : 'recovered_candidate_pending_validation',
        plan: null,
      }),
    ]);
    expect(f.database.prepare('SELECT * FROM probe_admissions').all()).toEqual([]);
  },
);
