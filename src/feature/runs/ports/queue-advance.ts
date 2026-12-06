import type { OnLimit, RunState } from '../types/index.ts';

/** The queue of the repository of a run: it advances when its runs change. */
export interface QueueAdvancePort {
  /** A run was saved: the queue of its repository looks at it once more. */
  runChanged(state: RunState): void;
  /** Moments a queue stopped by a usage limit may start again. */
  wakeMoments(): number[];
  /** Starts the queues that resume after a usage limit resets. */
  resume(mode: 'wake'): Promise<void>;
  /** What a usage limit does to the groups of the repository's runs: the queue's setting. */
  onLimitOf(repository: string): OnLimit;
  /**
   * Why an automatic probe of the repository must not start now (a stopped task queue, a
   * disabled area); null when it may. Manual probes never ask.
   */
  automaticProbeHold?(
    repository: string,
    experimentId?: string,
    provider?: string | null,
    runId?: string,
    issuing?: readonly string[],
  ): string | null;
}
