import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { rejected } from '../../../../../platform/errors/index.ts';
import { skillCandidates } from '../../../../agents/services/index.ts';
import type { ProbeLaunchInput } from '../../../types/index.ts';

export interface ProbeMaterializedInput {
  runtime: string;
  skillDirectories: string[];
  skills: string[];
  attachmentsDirectory: string | null;
}

/** Validate the actual copied attachments and effective runtime skill files, not only originals. */
export function verifyMaterializedProbeInput(
  input: ProbeLaunchInput,
  actual: ProbeMaterializedInput,
): void {
  const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  for (const attachment of input.attachments) {
    if (
      !actual.attachmentsDirectory ||
      digest(join(actual.attachmentsDirectory, attachment.fileName)) !==
        input.attachmentDigests?.[attachment.id]
    )
      throw rejected('a materialized attachment of the automatic probe changed');
  }
  for (const name of actual.skills) {
    const pin = input.skills.find(
      (skill) => skill.runtime === actual.runtime && skill.name === name,
    );
    const candidates = [
      ...new Set(skillCandidates(name, actual.skillDirectories).filter(existsSync)),
    ];
    if (!pin || candidates.length === 0 || candidates.some((path) => digest(path) !== pin.digest))
      throw rejected('an effective skill of the automatic probe differs from its pinned contents');
  }
}
