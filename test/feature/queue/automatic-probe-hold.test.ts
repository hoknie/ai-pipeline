import { describe, expect, it } from 'vitest';

import { automaticProbeHold } from '../../../src/feature/queue/services/policy/probe-hold.ts';
import {
  addItem,
  emptyGlobalQueue,
  emptyQueue,
  type GlobalQueue,
  type Queue,
} from '../../../src/feature/queue/types/index.ts';

/**
 * The only parts `automaticProbeHold` reads: the queues, the mode and the registry. Everything
 * else of the service stays out of the test.
 */
function holdOf(over: {
  scope?: 'project' | 'global';
  projectStatus?: Queue['status'];
  globalStatus?: GlobalQueue['status'];
  enabled?: boolean;
  repository?: string | null;
  setup?: (queue: Queue) => void;
}): (repository: string) => string | null {
  const repository = over.repository ?? '/repo';
  const queue = { ...emptyQueue(repository, 0, 1), status: over.projectStatus ?? 'stopped' };
  const global = { ...emptyGlobalQueue(0), status: over.globalStatus ?? 'stopped' };
  over.setup?.(queue);
  const dependencies = {
    store: {
      of: (path: string) =>
        path === repository ? queue : ({ repository: path, status: 'stopped' } as Queue),
      globalQueue: () => global,
      lines: { line: () => ({ ...queue, ...global, items: queue.items, runs: queue.runs }) },
      findItem: () => undefined,
    },
    scope: { current: () => over.scope ?? 'project' },
    registry: {
      entry: (path: string) =>
        path === repository ? { enabled: over.enabled ?? true } : undefined,
    },
  } as unknown as Parameters<typeof automaticProbeHold>[0] & {
    registry: Parameters<typeof automaticProbeHold>[1];
  };
  return (path) => automaticProbeHold(dependencies, dependencies.registry, path);
}

describe('the hold of an automatic probe', () => {
  it('waits while the project queue is stopped and starts when it runs', () => {
    const hold = holdOf({ projectStatus: 'stopped' });
    expect(hold('/repo')).toBe('the task queue of the project is stopped');
    const running = holdOf({ projectStatus: 'running' });
    expect(running('/repo')).toBeNull();
  });

  it('in the global mode the shared queue and the registry of the project decide', () => {
    const stopped = holdOf({ scope: 'global', globalStatus: 'stopped' });
    expect(stopped('/repo')).toBe('the task queue is stopped');
    const disabled = holdOf({ scope: 'global', globalStatus: 'running', enabled: false });
    expect(disabled('/repo')).toBe('the repository is disabled in the registry');
    const free = holdOf({ scope: 'global', globalStatus: 'running', enabled: true });
    expect(free('/repo')).toBeNull();
    // A project unknown to the registry has no hold from it.
    const unknown = holdOf({
      scope: 'global',
      globalStatus: 'running',
      enabled: false,
      repository: '/other',
    });
    expect(unknown('/repo')).toBeNull();
  });

  it('also honors a disabled project in project queue mode', () => {
    expect(holdOf({ projectStatus: 'running', enabled: false })('/repo')).toBe(
      'the repository is disabled in the registry',
    );
  });

  it.each(['project', 'global'] as const)(
    'yields to ready ordinary tasks in %s mode without advancing the queue',
    (scope) => {
      const ready = holdOf({
        scope,
        projectStatus: 'running',
        globalStatus: 'running',
        setup: (queue) => {
          addItem(queue, { pipeline: 'work', task: 'ordinary' }, 'item', 0);
        },
      });
      expect(ready('/repo')).toBe('ready ordinary tasks have priority');
      const postponed = holdOf({
        scope,
        projectStatus: 'running',
        globalStatus: 'running',
        setup: (queue) => {
          addItem(queue, { pipeline: 'work', task: 'ordinary', postponed: true }, 'item', 0);
        },
      });
      expect(postponed('/repo')).toBeNull();
    },
  );

  it.each(['project', 'global'] as const)(
    'yields to occupied %s slots even with no waiting items',
    (scope) => {
      const hold = holdOf({
        scope,
        projectStatus: 'running',
        globalStatus: 'running',
        setup: (queue) => {
          queue.runs.push('ordinary-run');
        },
      });
      expect(hold('/repo')).toBe('work occupies the task queue slots');
    },
  );
});
