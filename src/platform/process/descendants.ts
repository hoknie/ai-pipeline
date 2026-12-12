import { snapshotProcesses } from './ps.ts';

/** Best-effort cleanup, never exit proof: a process can escape between snapshots. */
export function watchDescendants(
  pid: number | undefined,
  snapshot = snapshotProcesses,
): {
  sample(): Promise<void>;
  signal(signal: NodeJS.Signals): Promise<void>;
} {
  const known = new Set<number>();
  const sample = async () => {
    if (pid === undefined) return;
    const rows = await snapshot();
    // Rounded ps elapsed cannot distinguish a reparented descendant from a reused
    // PID, even with a matching birth estimate. Require current ancestry/group
    // evidence for signalling; losing that evidence never releases the exit fence.
    known.clear();
    let changed = true;
    while (changed) {
      changed = false;
      for (const row of rows) {
        if (row.pid === pid || known.has(row.pid)) continue;
        if (row.ppid === pid || row.pgid === pid || known.has(row.ppid)) {
          known.add(row.pid);
          changed = true;
        }
      }
    }
  };
  return {
    sample,
    async signal(signal) {
      // A stale PID is not authority to signal: it may already belong to someone else.
      try {
        await sample();
      } catch {
        return;
      }
      for (const child of known.keys()) {
        try {
          process.kill(child, signal);
        } catch {
          // ESRCH/EPERM do not establish whole-tree exit.
        }
      }
    },
  };
}
