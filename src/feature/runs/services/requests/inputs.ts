import { rejected } from '../../../../platform/errors/index.ts';
import { refExists, runGit } from '../../../../platform/git/index.ts';
import {
  groupsFromTask,
  type NewGroup,
  type RunRequest,
  type RunState,
} from '../../types/index.ts';

export async function checkTargetRef(
  repository: string,
  target: RunRequest['deliveryBranch'],
): Promise<void> {
  if (!target) return;
  if (
    (
      await runGit(repository, ['check-ref-format', '--branch', target.name], {
        allowFailure: true,
      })
    ).code !== 0
  )
    throw rejected('deliveryBranch must contain a valid local branch name');
  const exists = await refExists(repository, `refs/heads/${target.name}`);
  if (target.strategy === 'existing' && !exists)
    throw rejected(`deliveryBranch \`${target.name}\` does not exist`);
  if (target.strategy === 'create' && exists)
    throw rejected(`deliveryBranch \`${target.name}\` already exists`);
}

/** The groups of a probe: the split task again, or the groups of the run as they were given. */
export function probeGroups(base: RunState): NewGroup[] {
  if (base.split !== null) return groupsFromTask(base.split.task, base.run.title ?? undefined);
  return base.groups.map(({ title, task }) => ({ title, task }));
}
