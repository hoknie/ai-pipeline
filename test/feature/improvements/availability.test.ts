import { expect, it, vi } from 'vitest';
import { createImprovementAvailability } from '../../../src/app/improvements/availability.ts';
import type {
  AgentsService,
  ProvidersService,
} from '../../../src/feature/agents/services/index.ts';
import type { ConfigService } from '../../../src/feature/swarm-config/services/index.ts';

it('refreshes expired discovery directly before admission, without a settings request', async () => {
  let time = 0;
  const selection = { agent: 'claude' as const, provider: 'host', model: 'model' };
  const loaded = { runtimes: {}, providers: [{ slug: 'host' }] };
  const config = {
    load: () => loaded,
    resolveImprovementPolicy: () => ({
      ...selection,
      unavailableReason: { code: 'model_unavailable' },
    }),
  } as unknown as ConfigService;
  const models = vi.fn(async () => [{ index: 0, error: null, models: [{ id: 'model' }] }]);
  const providers = {
    models,
    stateOf: () => ({ enabled: true, access: [{ available: true, runtime: 'claude', index: 0 }] }),
  } as unknown as ProvidersService;
  const availability = createImprovementAvailability({
    config,
    providers,
    agents: {} as AgentsService,
    now: () => time,
  });
  expect(availability.cached('/repo')(selection)).toBe(false);
  expect((await availability.read('/repo'))(selection)).toBe(true);
  expect(models).toHaveBeenCalledTimes(1);
  time = 60_000;
  expect(availability.cached('/repo')(selection)).toBe(false);
  expect((await availability.read('/repo'))(selection)).toBe(true);
  expect(models).toHaveBeenCalledTimes(2);
  models.mockRejectedValueOnce(new Error('catalog offline'));
  time = 120_000;
  expect((await availability.read('/repo'))(selection)).toBe(false);
});
