import type { RegistryService } from '../../../repos/services/index.ts';
import type { QueueServices } from '../create.ts';
import { allGroups, type RunState } from '../../../runs/types/index.ts';
import {
  GLOBAL_KEY,
  itemReadiness,
  matchesFilter,
  occupiesSlot,
  type Queue,
  type QueueItem,
} from '../../types/index.ts';

interface ProbeWorkPolicy {
  lookup(id: string): RunState | undefined;
  matches?(repository: string, item: QueueItem): boolean;
  all?(): RunState[];
  candidate?: string | undefined;
  issuing?: readonly string[] | undefined;
}

/** Queued probes do not yet own a place; issued probes and ordinary runs do. */
function occupiedRuns(queue: Queue, work?: ProbeWorkPolicy): Set<string> {
  const inScope = (state: RunState) =>
    queue.repository === GLOBAL_KEY || state.run.repository === queue.repository;
  const occupied = new Set(
    queue.runs.filter((id) => {
      const state = work?.lookup(id);
      return state === undefined || occupiesSlot(state);
    }),
  );
  for (const state of work?.all?.() ?? []) {
    if (!inScope(state) || !occupiesSlot(state)) continue;
    if (state.run.probeOf === null || allGroups(state).some((group) => group.attempts.length > 0))
      occupied.add(state.run.id);
  }
  for (const id of work?.issuing ?? []) {
    const state = work?.lookup(id);
    if (state !== undefined && inScope(state)) occupied.add(id);
  }
  if (work?.candidate !== undefined) occupied.delete(work.candidate);
  return occupied;
}

function ordinaryHold(
  queue: Queue,
  store: QueueServices['store'],
  work?: ProbeWorkPolicy,
): string | null {
  if (occupiedRuns(queue, work).size >= queue.parallel) return 'work occupies the task queue slots';
  const lookup = (id: string) => work?.lookup(id);
  if (
    queue.items.some(
      (item) =>
        !item.postponed &&
        matchesFilter(queue.filter, item) &&
        !(queue.skipFailed && item.error !== null) &&
        !(item.run !== null && lookup(item.run)?.run.hold === 'paused') &&
        itemReadiness(store.findItem, item, lookup) === 'ready',
    )
  )
    return 'ready ordinary tasks have priority';
  return null;
}

/** Read-only admission policy; checking research never advances or starts the task queue. */
export function automaticProbeHold(
  queue: Pick<QueueServices, 'store' | 'scope'>,
  registry: Pick<RegistryService, 'entry'>,
  repository: string,
  work?: ProbeWorkPolicy,
): string | null {
  const { store, scope } = queue;
  if (scope.current() === 'global') {
    if (store.globalQueue().status === 'stopped') return 'the task queue is stopped';
    if (registry.entry(repository)?.enabled === false)
      return 'the repository is disabled in the registry';
    return ordinaryHold(
      store.lines.line(
        GLOBAL_KEY,
        (path) => registry.entry(path)?.enabled !== false,
        work?.matches,
      ),
      store,
      work,
    );
  }
  if (store.of(repository).status === 'stopped') return 'the task queue of the project is stopped';
  if (registry.entry(repository)?.enabled === false)
    return 'the repository is disabled in the registry';
  return ordinaryHold(store.of(repository), store, work);
}
