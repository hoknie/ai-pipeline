import type { RunState } from '../../types/index.ts';

/** Removing a held candidate can expose another candidate hidden by runtime capacity. */
export function selectedProbeHolds(
  select: (blocked: Set<string>) => { start: { state: RunState }[] },
  issuanceHold?: (state: RunState, issuing: readonly string[]) => string | null,
): Set<string> {
  const blocked = new Set<string>();
  while (true) {
    const issuing: string[] = [];
    let retry = false;
    for (const { state } of select(blocked).start) {
      if (state.run.probeOf === null || issuing.includes(state.run.id)) continue;
      const hold = issuanceHold ? issuanceHold(state, issuing) : 'probe policy unavailable';
      if (hold !== null) {
        blocked.add(state.run.id);
        retry = true;
        break;
      }
      issuing.push(state.run.id);
    }
    if (!retry) return blocked;
  }
}
