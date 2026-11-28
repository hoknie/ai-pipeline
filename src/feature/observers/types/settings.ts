export const OBSERVER_WORKERS_MAX = 20;

export const OBSERVER_REPAIRS_MAX = 50;

export const OBSERVER_REPAIR_WINDOW_MAX = 86400;

export const OBSERVER_REPAIR_INTERVAL_MAX = 3600;

export interface ObserverProject {
  repository: string;
  /** `null`: the project has no limit of its own. */
  maxWorkers: number | null;
}

/** Settings of the observers; one set per daemon. */
export interface ObserverSettings {
  enabled: boolean;
  workers: number;
  maxRepairs: number;
  /** The window of a repair series (seconds); `maxRepairs` counts started repairs inside it. */
  repairWindowSeconds: number;
  /** The pause between the attempts of a series (seconds). */
  repairIntervalSeconds: number;
  projects: ObserverProject[];
  /** YAML fields of the specialist: name, model, runtime, permissions, timeout, tools, prompt, … */
  specialist: Record<string, unknown>;
}

export function defaultObserverSettings(): ObserverSettings {
  return {
    enabled: false,
    workers: 1,
    maxRepairs: 5,
    repairWindowSeconds: 600,
    repairIntervalSeconds: 60,
    projects: [],
    specialist: {},
  };
}
