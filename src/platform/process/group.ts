/** ESRCH covers only the original group, not descendants that called setsid/setpgid.
 * Only a caller with an external containment guarantee may use it as tree-exit proof.
 */
export function processGroupGone(pid: number | undefined, treeContained = false): boolean {
  if (pid === undefined) return true;
  try {
    process.kill(-pid, 0);
    return false;
  } catch (error) {
    return treeContained && (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}
