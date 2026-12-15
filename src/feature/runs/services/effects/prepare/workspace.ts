import { NETWORK_FRESH_MS } from '../../../../network/types/index.ts';
import type { FailReason, Group, RunState } from '../../../types/index.ts';
import type { EffectDependencies } from '../context.ts';
import { ensureGroupWorktree } from '../worktrees.ts';
import { pinWorkspaceIdentity, verifyWorkspaceIdentity } from './workspace-identity.ts';

/** Workspace and network preparation have no process authority until the final serial fence. */
export async function readyWorkspace(
  deps: EffectDependencies,
  state: RunState,
  group: Group,
  fail: (reason: FailReason) => Promise<void>,
): Promise<string | null> {
  let worktree: string;
  try {
    await verifyWorkspaceIdentity(state, group);
    worktree = await ensureGroupWorktree(state, group);
    await pinWorkspaceIdentity(state, group);
  } catch (error) {
    await fail({ kind: 'git', message: (error as Error).message });
    return null;
  }
  const network = await deps.network.ensureFresh(NETWORK_FRESH_MS);
  if (network.state === 'down') {
    await fail({ kind: 'network', problem: network.problem ?? 'network is down' });
    return null;
  }
  return worktree;
}
