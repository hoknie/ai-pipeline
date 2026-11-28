import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Runtime } from '../../../../agents/types/index.ts';

const checkpointName = '.aip-history-checkpoint';

/** Only a post-exit snapshot can certify what a compact continuation is allowed to omit. */
export function checkpointHistory(
  runtime: Runtime,
  directory: string,
  sessionId: string,
  seq: number,
): void {
  try {
    const fingerprint = runtime.historyFingerprint?.(directory, sessionId);
    if (!fingerprint) return;
    const path = join(directory, checkpointName);
    writeFileSync(`${path}.tmp`, JSON.stringify({ sessionId, seq, fingerprint }), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  } catch {
    // Missing or unwritable proof means a fresh full-context generation at the next preflight.
  }
}

/** Old state without a checkpoint is not proof of preservation; it safely starts afresh. */
export function preservedHistory(
  runtime: Runtime,
  directory: string,
  sessionId: string,
  seq: number | undefined,
): boolean {
  try {
    if (seq === undefined || runtime.canResume?.(directory, sessionId) !== true) return false;
    const checkpoint: unknown = JSON.parse(readFileSync(join(directory, checkpointName), 'utf8'));
    if (!checkpoint || typeof checkpoint !== 'object') return false;
    const stored = checkpoint as Record<string, unknown>;
    return (
      stored.sessionId === sessionId &&
      stored.seq === seq &&
      typeof stored.fingerprint === 'string' &&
      runtime.historyFingerprint?.(directory, sessionId) === stored.fingerprint
    );
  } catch {
    return false;
  }
}
