import { rejected } from '../../../../../platform/errors/index.ts';
import { readVerificationHandoff } from '../../../../../platform/git/verification/handoff.ts';
import { git } from '../../../../../platform/git/index.ts';
import type { Attempt, Group, RunState } from '../../../types/index.ts';
import { finalUnitContext } from '../../../types/unit-plan/final.ts';
import type { VerificationInputOptions } from '../../../types/verification/input-options.ts';
import { worktreePath } from '../../effects/worktrees.ts';

/** A fresh gate on a different tree cannot certify the previously accepted handoff. */
export async function assertFinalSubmission(
  state: RunState,
  group: Group,
  attempt: Attempt,
  options: VerificationInputOptions,
): Promise<void> {
  if (!finalUnitContext(state, group, attempt)) return;
  const submission = group.unitPlan?.units.at(-1)?.handoff?.submission;
  if (!submission) throw rejected('unitPlan final has no authenticated accepted submission');
  const tree = worktreePath(state, group);
  const current = await readVerificationHandoff(
    tree,
    options.provenIgnoredOutputs ?? [],
    state.run.config.workspace.include,
  );
  // The ack already proved these exact byte/mode/config facts against the submitted
  // tree. Equal content on the same HEAD needs no second per-file submission proof;
  // the index is the one fact deliberately excluded from that content witness.
  if (current.head !== submission.head || current.content !== submission.content)
    throw rejected('unitPlan final differs from accepted submission');
  if (
    (await git(tree, '--no-replace-objects', 'write-tree')) !==
    (await git(tree, '--no-replace-objects', 'rev-parse', `${submission.head}^{tree}`))
  )
    throw rejected('unitPlan final index differs from accepted submission');
}
