import { conflict } from '../../../../platform/errors/index.ts';
import type { DecisionCommand, DecisionContext } from '../../types/decisions.ts';
import { decisionSubjectBinding } from './preview.ts';
import type { DecisionDependencies } from './service.ts';

/** Only a saved, authorized, still-current displayed revision can be declined. */
export async function showRejectionPreview(
  deps: DecisionDependencies,
  command: DecisionCommand,
  context: DecisionContext,
) {
  const binding = decisionSubjectBinding(deps.repository, deps.state, command);
  await deps.authorization.authorize(context, {
    ...command,
    action: 'read',
    pipeline: binding.pipeline,
    sourceRootIds: binding.proposal.sourceRootIds,
  });
  const preview = deps.previews.find(command.proposalId, command.previewDigest);
  if (
    binding.state.stage !== 'awaiting_decision' ||
    binding.state.rev !== command.expectedRevision ||
    !preview ||
    preview.repository !== command.repository ||
    preview.expectedRevision !== command.expectedRevision
  )
    throw conflict('improvements.preview', 'Proposal preview is stale');
  return preview;
}
