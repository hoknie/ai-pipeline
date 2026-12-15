import type { Incident, RunRepair } from '../../runs/types/index.ts';
import type { ObserverSettings } from './settings.ts';

/** The attempts of the open series the task has left; `maxRepairs` is read from the live settings. */
export function attemptsLeft(repair: RunRepair, maxRepairs: number): number {
  return Math.max(0, maxRepairs - repair.repairs);
}

/**
 * How the open series of the task ends before the repairs are planned: `true` — the task is given
 * up to a person, `false` — the series is forgotten without a mark, `null` — the series goes on.
 * The attempts spent on a task the observer cannot work with still end the series: the task gets
 * no mark of a give-up, only a fresh window when the observer may work again.
 */
export function seriesEnd(
  repair: RunRepair,
  settings: ObserverSettings,
  now: number,
  /** The incidents of the task still open, including the ones the observer reported on. */
  incidents: readonly Incident[],
  mayWork: boolean,
): boolean | null {
  const { series } = repair;
  // The last admitted worker still owns the incident. Publishing an ignored
  // series-ended transition here would requeue observation before it could report.
  if (series === null || repair.incident !== null) return null;
  const stuck = incidents.some(
    (incident) => incident.key === series.last.key || incident.group === series.last.group,
  );
  if (attemptsLeft(repair, settings.maxRepairs) <= 0 && stuck) return mayWork;
  if (now >= series.windowAt) return false;
  return null;
}
