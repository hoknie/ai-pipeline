import { realpath } from 'node:fs/promises';
import type { VerificationInputsProvider } from '../../feature/runs/services/index.ts';
import { worktreePath } from '../../feature/runs/services/index.ts';
import { captureVerificationSnapshot } from '../../platform/git/verification/snapshot.ts';
import { rejected } from '../../platform/errors/index.ts';
import { syntaxDefinition, syntaxInputOptions, type syntaxKey } from './syntax-capture.ts';

/** Reconstruct current inputs, never execution authority, from the durable keyed identity.
 * A newly captured snapshot cannot attest an old check: its HMAC must still match the
 * persisted receipt. Changed bytes therefore remain stale across process/lifecycle loss. */
export function syntaxComparisonInputs(
  key: () => ReturnType<typeof syntaxKey>,
): VerificationInputsProvider {
  return {
    async acquire(state, group, attempt) {
      const authenticationKey = await key();
      const worktree = await realpath(worktreePath(state, group));
      const snapshot = await captureVerificationSnapshot(
        worktree,
        [],
        state.run.config.workspace.include,
      );
      return {
        options(receipt) {
          if (
            receipt.runId !== state.run.id ||
            receipt.groupId !== group.slug ||
            receipt.attemptSeq !== attempt.seq ||
            receipt.generation !== attempt.generation ||
            !syntaxDefinition({ ...receipt, command: receipt.argv.join(' ') })
          )
            throw rejected('managed syntax comparison is outside its receipt');
          return syntaxInputOptions(
            worktree,
            receipt.argv,
            receipt.revision,
            receipt.inputRev,
            authenticationKey,
            snapshot,
            state.run,
          );
        },
        release() {},
      };
    },
  };
}
