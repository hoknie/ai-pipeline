import type { Specialist } from '../../../swarm-config/types/index.ts';
import type { IncidentKind } from '../constants.ts';

/** A state of a group an observer repairs; `key` includes the attempts of the group. */
export interface Incident {
  key: string;
  kind: IncidentKind;
  group: string;
  detail: string;
}

/** The open window of repairs of a task: the count lives in `RunRepair.repairs`. */
export interface RepairSeries {
  /** The window of the series ends at this moment (ms). */
  windowAt: number;
  /** The pause between the attempts of the series (ms), fixed when the series opened. */
  intervalMs: number;
  /** The incident the series worked on last; by it the series judges the task as stuck. */
  last: Incident;
}

export interface RunRepair {
  /** An observer may take the incidents of the run. */
  allowed: boolean;
  /** Repairs started within the open series of the run. */
  repairs: number;
  /** The open series of repairs; null when no window is open. */
  series: RepairSeries | null;
  /** The window is spent in vain and the task waits for a person; only a person lifts this. */
  givenUp: boolean;
  /** Keys of incidents the observer reported on. */
  taken: string[];
  /** The incident being repaired; set from the start of a repair to its end. */
  incident: Incident | null;
  /** Profile of the observer when the repair started. */
  specialist: Specialist | null;
  /** Why the observer cancelled the whole run. */
  cancelReason: string | null;
  /** Until this moment (ms) a new repair does not start; null when there is no pause. */
  retryAt: number | null;
}

export function emptyRepair(): RunRepair {
  return {
    allowed: true,
    repairs: 0,
    series: null,
    givenUp: false,
    taken: [],
    incident: null,
    specialist: null,
    cancelReason: null,
    retryAt: null,
  };
}
