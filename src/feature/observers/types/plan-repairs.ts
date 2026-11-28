import {
  type Group,
  type Incident,
  type IncidentKind,
  type Problem,
  type RunState,
  allGroups,
  findGroup,
  runProblems,
} from '../../runs/types/index.ts';
import type { ObserverSettings } from './settings.ts';
import { attemptsLeft } from './repair-series.ts';

/** The runtime whose usage limit holds repairs when the profile names none. */
const DEFAULT_OBSERVER_RUNTIME = 'claude';

/** Whether a runtime cannot start an agent in a repository now (off or not found). */
export type RuntimeUnavailable = (repository: string, runtime: string) => boolean;

/** The default: every runtime is available. */
export const ALL_AVAILABLE: RuntimeUnavailable = () => false;

/** The runtime the observer works on: the one its profile names, `claude` by default. */
export function observerRuntime(settings: ObserverSettings): string {
  return typeof settings.specialist.runtime === 'string'
    ? settings.specialist.runtime
    : DEFAULT_OBSERVER_RUNTIME;
}

const KINDS: Partial<Record<Problem['reason'], IncidentKind>> = {
  needs_human: 'question',
  failed: 'failed',
  conflict: 'conflict',
  apply_failed: 'delivery',
};

function detailOf(group: Group, kind: IncidentKind): string {
  switch (kind) {
    case 'question':
      return group.question ?? '';
    case 'delivery':
      return group.delivery.reason ?? '';
    default:
      return group.reason ?? '';
  }
}

/** Whether the group waits for a person: its question is for a person only and is open. */
export function waitsForPerson(group: Group): boolean {
  return group.status === 'needs_human' && group.humanOnly !== null;
}

/** Open questions for a person only in a task, service groups left out. */
export function personQuestions(state: RunState): Group[] {
  return allGroups(state).filter((group) => group.slug !== '_repair' && waitsForPerson(group));
}

/** Whether the last attempt of the group failed because its runtime is unavailable still. */
function waitsForRuntime(group: Group, repository: string, unavailable: RuntimeUnavailable) {
  const attempt = group.attempts.at(-1);
  const kind = attempt?.reason?.kind;
  return (
    attempt !== undefined &&
    (kind === 'runtime_disabled' || kind === 'runtime_not_found') &&
    unavailable(repository, attempt.runtime)
  );
}

/**
 * Incidents of a task an observer may take: the problems of the run without the ones a person
 * caused (`cancelled`) or time solves (`usage_limit`), without questions for a person only and
 * without the incidents that wait for the runtime of the observer.
 */
export function openIncidents(
  state: RunState,
  unavailable: RuntimeUnavailable = ALL_AVAILABLE,
): Incident[] {
  const incidents: Incident[] = [];
  for (const problem of runProblems(state)) {
    const kind = KINDS[problem.reason];
    if (kind === undefined || problem.group === null) continue;
    const group = findGroup(state, problem.group);
    if (!group) continue;
    if (kind === 'question' && group.humanOnly !== null) continue;
    if (kind === 'failed' && waitsForRuntime(group, state.run.repository, unavailable)) continue;
    incidents.push({ key: problem.key, kind, group: group.slug, detail: detailOf(group, kind) });
  }
  return incidents;
}

/**
 * The incidents of a task an observer has not reported on yet: `openIncidents` without the ones
 * the observer already took.
 */
export function repairIncidents(
  state: RunState,
  unavailable: RuntimeUnavailable = ALL_AVAILABLE,
): Incident[] {
  const taken = new Set(state.run.repair.taken);
  return openIncidents(state, unavailable).filter((incident) => !taken.has(incident.key));
}

/**
 * Whether an observer may work with the incidents of a task: observers are on, the project is
 * connected, the task is not forbidden to them, it has no hold and the runtime of the observer is
 * available in the project.
 */
export function observersMayWork(
  state: RunState,
  settings: ObserverSettings,
  unavailable: RuntimeUnavailable = ALL_AVAILABLE,
): boolean {
  const { run } = state;
  return (
    settings.enabled &&
    settings.projects.some((project) => project.repository === run.repository) &&
    run.repair.allowed &&
    run.hold === null &&
    !unavailable(run.repository, observerRuntime(settings))
  );
}

/**
 * Whether an observer may take the incidents of a task: it may work with them, the task is not
 * given up to a person and its open series has attempts left (`maxRepairs` from the live settings).
 */
export function repairAdmitted(
  state: RunState,
  settings: ObserverSettings,
  unavailable: RuntimeUnavailable = ALL_AVAILABLE,
): boolean {
  const { repair } = state.run;
  return (
    observersMayWork(state, settings, unavailable) &&
    !repair.givenUp &&
    attemptsLeft(repair, settings.maxRepairs) > 0
  );
}

/** What the queue and the views ask about a task: does an observer take its incident now. */
export interface RepairPolicy {
  /** An observer may take an incident of the task, and the task has one. */
  takesIncident(state: RunState): boolean;
  /** An observer may take incidents of the task. */
  admitted(state: RunState): boolean;
  /**
   * The window of the task is spent in vain or the task is given up, and an open incident waits:
   * a person must return the task to the observers. Tasks an observer may not work on stay quiet.
   */
  exhausted(state: RunState): boolean;
}

/** The policy of the settings under the availability of runtimes. */
export function repairPolicy(
  settings: ObserverSettings,
  unavailable: RuntimeUnavailable = ALL_AVAILABLE,
): RepairPolicy {
  return {
    takesIncident: (state) =>
      repairIncidents(state, unavailable).length > 0 &&
      repairAdmitted(state, settings, unavailable),
    admitted: (state) => repairAdmitted(state, settings, unavailable),
    exhausted: (state) =>
      state.run.repair.incident === null &&
      (state.run.repair.givenUp || state.run.repair.repairs >= settings.maxRepairs) &&
      openIncidents(state, unavailable).length > 0,
  };
}

/** When the state of an incident began (ms); the older an incident, the sooner it is repaired. */
function incidentSince(state: RunState, incident: Incident): number {
  const group = findGroup(state, incident.group);
  const ended = group?.attempts.at(-1)?.finishedAt ?? null;
  const since = incident.kind === 'delivery' ? (group?.delivery.finishedAt ?? ended) : ended;
  return since ?? state.run.createdAt;
}

export interface RepairStart {
  state: RunState;
  incident: Incident;
}

/**
 * The tasks whose incident an observer takes now. `holds` maps runtimes held by a usage limit to
 * the moment it resets; a task whose last repair failed waits until `run.repair.retryAt` before an
 * observer takes it again. The repairs running now count against `workers` and `maxWorkers`, a
 * task has one repair at a time, and the oldest incidents go first.
 */
export function planRepairs(
  settings: ObserverSettings,
  states: Iterable<RunState>,
  holds: ReadonlyMap<string, number>,
  now: number,
  unavailable: RuntimeUnavailable = ALL_AVAILABLE,
): RepairStart[] {
  if (!settings.enabled) return [];
  if (holds.has(observerRuntime(settings))) return [];
  const all = [...states];
  let running = 0;
  const byProject = new Map<string, number>();
  for (const state of all) {
    if (state.run.repair.incident === null) continue;
    running += 1;
    byProject.set(state.run.repository, (byProject.get(state.run.repository) ?? 0) + 1);
  }
  const candidates: (RepairStart & { since: number })[] = [];
  for (const state of all) {
    const { retryAt } = state.run.repair;
    if (
      state.run.repair.incident !== null ||
      (retryAt !== null && retryAt > now) ||
      !repairAdmitted(state, settings, unavailable)
    )
      continue;
    const found = repairIncidents(state, unavailable)
      // Another delivery of the task goes on: its refusal is not a state to repair yet.
      .filter((incident) => incident.kind !== 'delivery' || state.run.pendingDelivery === null)
      .map((incident) => ({ incident, since: incidentSince(state, incident) }))
      .sort((left, right) => left.since - right.since)[0];
    if (found) candidates.push({ state, ...found });
  }
  candidates.sort(
    (left, right) =>
      left.since - right.since || left.state.run.id.localeCompare(right.state.run.id, 'en'),
  );
  const starts: RepairStart[] = [];
  for (const { state, incident } of candidates) {
    if (running >= settings.workers) break;
    const repository = state.run.repository;
    const limit = settings.projects.find(
      (project) => project.repository === repository,
    )?.maxWorkers;
    if (limit !== null && limit !== undefined && (byProject.get(repository) ?? 0) >= limit)
      continue;
    starts.push({ state, incident });
    running += 1;
    byProject.set(repository, (byProject.get(repository) ?? 0) + 1);
  }
  return starts;
}
