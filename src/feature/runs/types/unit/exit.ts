import type { Denial, Usage } from '../../../agents/types/index.ts';
import type { FailReason, OnLimit } from '../index.ts';

/** Durable CLI outcome, held until the writer's physical-exit fence is released. */
export interface AttemptExit {
  resumeRefusedBeforeTask?: boolean;
  writerTreeExited?: boolean;
  writerElapsedMs?: number;
  sessionId: string | null;
  usage: Usage | null;
  failure: FailReason | null;
  outsideChanges: string[];
  outsideChangesUnknown?: boolean;
  denials?: Denial[];
  onLimit?: OnLimit;
  reply?: string | null;
}
