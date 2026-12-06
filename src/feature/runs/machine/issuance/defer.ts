import { findGroup } from '../../types/index.ts';
import type { Ctx } from '../events.ts';

/** Release a scheduler reservation that never acquired a child process. */
export function deferAttempt(m: Ctx, slug: string, seq: number): void {
  const group = findGroup(m.state, slug);
  const attempt = group?.attempts.at(-1);
  if (!group || !attempt || attempt.seq !== seq || attempt.status !== 'running') return;
  if (!attempt.unspawnedPending || attempt.reason !== null) return;
  group.pending = attempt.unspawnedPending;
  group.attempts.pop();
  group.status = 'queued';
}
