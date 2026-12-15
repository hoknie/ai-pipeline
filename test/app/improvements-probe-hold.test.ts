import { describe, expect, it, vi } from 'vitest';
import { improvementProbeHold } from '../../src/app/improvements/automation/probe-hold.ts';
import { emptyQueue } from '../../src/feature/queue/types/index.ts';

function setup() {
  const queue = emptyQueue('/repo', 0);
  queue.status = 'running';
  const owner = vi.fn<() => string | null>(() => null);
  const provider = { enabled: true, status: 'available' };
  const selected = { slug: 'paid' };
  const loaded = { providers: [selected] };
  const services = {
    improvementsEnabled: true,
    improvements: { probes: { hold: owner } },
    config: { load: vi.fn(() => loaded) },
    providers: { stateOf: vi.fn(() => provider) },
    registry: { entry: () => ({ enabled: true }) },
    queue: {
      scope: { current: () => 'project' },
      store: { of: () => queue, findItem: () => undefined },
    },
    runs: { states: { lookup: () => undefined, all: () => [] } },
    tags: { of: () => [] },
  } as unknown as Parameters<typeof improvementProbeHold>[0];
  return { services, owner, provider, loaded, selected };
}

describe('live automatic probe app policy', () => {
  it('holds disabled automatic work before reading the owner, models or policy', () => {
    const f = setup();
    f.services.improvementsEnabled = false;
    expect(improvementProbeHold(f.services, '/repo', 'experiment')).toBe(
      'Improvements are disabled',
    );
    expect(f.owner).not.toHaveBeenCalled();
    expect(f.services.config.load).not.toHaveBeenCalled();
  });
  it('consults the exact owner on every check and holds paused/off/restricted ownership', () => {
    const f = setup();
    expect(improvementProbeHold(f.services, '/repo', 'experiment')).toBeNull();
    f.owner.mockReturnValue('the improvement is paused');
    expect(improvementProbeHold(f.services, '/repo', 'experiment')).toBe(
      'the improvement is paused',
    );
    f.owner.mockReturnValue('the live policy disallows this change kind');
    expect(improvementProbeHold(f.services, '/repo', 'experiment')).toBe(
      'the live policy disallows this change kind',
    );
    expect(f.owner).toHaveBeenCalledWith('experiment');
  });

  it('rereads provider configuration and provider-agent state instead of its pinned snapshot', () => {
    const f = setup();
    expect(improvementProbeHold(f.services, '/repo', 'experiment', 'paid')).toBeNull();
    f.provider.enabled = false;
    expect(improvementProbeHold(f.services, '/repo', 'experiment', 'paid')).toContain(
      'disabled or unavailable',
    );
    f.provider.enabled = true;
    f.provider.status = 'unavailable';
    expect(improvementProbeHold(f.services, '/repo', 'experiment', 'paid')).toContain(
      'disabled or unavailable',
    );
    f.loaded.providers = [];
    expect(improvementProbeHold(f.services, '/repo', 'experiment', 'paid')).toContain(
      'no longer configured',
    );
    expect(f.services.config.load).toHaveBeenCalledTimes(4);
  });

  it('fails closed on unknown owner and on errors resolving live policy', () => {
    const f = setup();
    expect(improvementProbeHold(f.services, '/repo')).toContain('owner');
    f.owner.mockImplementation(() => {
      throw new Error('unavailable');
    });
    expect(improvementProbeHold(f.services, '/repo', 'experiment')).toContain('unavailable');
  });
});
