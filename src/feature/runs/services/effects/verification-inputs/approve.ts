import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';

import { rejected } from '../../../../../platform/errors/index.ts';
import { verificationCwd } from '../../../../../platform/git/verification/inputs.ts';
import type { Group, RunState } from '../../../types/index.ts';
import type { VerificationReceiptV1 } from '../../../types/verification/receipt.ts';
import { worktreePath } from '../worktrees.ts';
import type { VerificationInputOptions } from './collect.ts';

/** Call only after canonical approval; retain the accepted spelling independently of realpath. */
export function verificationInvocationPaths(
  options: VerificationInputOptions,
): NonNullable<VerificationReceiptV1['invocationPaths']> {
  const paths = {
    worktree: resolve(options.worktree),
    cwd: resolve(options.worktree, options.cwd),
  };
  if (
    !options.invocationApproved ||
    options.secretValues?.some(
      (secret) => secret !== '' && Object.values(paths).some((path) => path.includes(secret)),
    )
  )
    throw rejected('verification invocation is not approved');
  return paths;
}

/** Check the already bound invocation even when the command has removed its cwd. */
export function assertVerificationInvocation(
  state: RunState,
  group: Group,
  options: VerificationInputOptions,
  cwd: string,
  argv: readonly string[],
  paths?: VerificationReceiptV1['invocationPaths'],
): void {
  if (
    resolve(options.worktree) !== (paths?.worktree ?? resolve(worktreePath(state, group))) ||
    resolve(options.worktree, options.cwd) !== (paths?.cwd ?? resolve(options.worktree, cwd)) ||
    argv.length !== options.argv.length ||
    argv.some((arg, i) => arg !== options.argv[i])
  )
    throw rejected('verification inputs do not match the bound invocation');
}

/** Bind observations to this checkout and the trusted invocation, not producer labels. */
export async function approveVerificationInputs(
  state: RunState,
  group: Group,
  options: VerificationInputOptions,
  cwd: string,
  argv?: readonly string[],
): Promise<string> {
  try {
    if ((await realpath(options.worktree)) !== (await realpath(worktreePath(state, group))))
      throw new Error('foreign worktree');
    if (
      argv &&
      (argv.length !== options.argv.length || argv.some((arg, i) => arg !== options.argv[i]))
    )
      throw new Error('foreign invocation');
    const expected = await verificationCwd(options.worktree, cwd);
    if ((await verificationCwd(options.worktree, options.cwd)) !== expected)
      throw new Error('foreign cwd');
    return expected;
  } catch {
    throw rejected('verification inputs are not available for this attempt');
  }
}
