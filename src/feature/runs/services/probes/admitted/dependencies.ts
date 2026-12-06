import { createHash } from 'node:crypto';

import { rejected } from '../../../../../platform/errors/index.ts';
import type { AgentsService } from '../../../../agents/services/index.ts';
import type { ConfigService } from '../../../../swarm-config/services/index.ts';
import { RUNTIMES } from '../../../../swarm-config/types/index.ts';
import type { RunAttachmentsPort } from '../../../ports/index.ts';
import type { ProbeExperiment, RunState } from '../../../types/index.ts';
import { verifyProbeLaunchInput } from '../details/helpers.ts';

/** Recheck the original stored attachment bytes and the effective local skill catalog. */
export async function verifyProbeLaunchDependencies(
  experiment: ProbeExperiment,
  source: RunState,
  dependencies: { attachments: RunAttachmentsPort; agents: AgentsService; config: ConfigService },
): Promise<void> {
  if (experiment.automatic !== true) return;
  verifyProbeLaunchInput(experiment, source);
  const input = experiment.input!;
  for (const ref of input.attachments) {
    if (!dependencies.attachments.read) throw rejected('attachment bytes cannot be verified');
    const bytes = await dependencies.attachments.read(source.run, ref.id);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (bytes.byteLength !== ref.size || digest !== input.attachmentDigests?.[ref.id])
      throw rejected('a pinned attachment of the automatic probe changed');
  }
  const catalog = dependencies.agents.catalog(experiment.repository, dependencies.config.home());
  const entries = new Set<string>();
  for (const runtime of RUNTIMES) {
    for (const skill of catalog[runtime].skills) {
      if (skill.file) entries.add(JSON.stringify([runtime, skill.name, skill.file]));
    }
  }
  const expected = input.skills.map(({ runtime, name, path }) =>
    JSON.stringify([runtime, name, path]),
  );
  if (JSON.stringify([...entries].sort()) !== JSON.stringify([...new Set(expected)].sort()))
    throw rejected('the skill manifest of the automatic probe changed');
  // Reading remote attachment storage yielded: ensure the synchronous dependencies still match.
  verifyProbeLaunchInput(experiment, source);
}
