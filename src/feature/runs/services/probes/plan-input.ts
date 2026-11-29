import { rejected } from '../../../../platform/errors/index.ts';
import {
  type ResolvedConfig,
  checkVariant,
  findPipeline,
} from '../../../swarm-config/types/index.ts';
import type { Group, RunState } from '../../types/index.ts';

export function groupOf(state: RunState, slug: string | null): Group {
  if (slug === null) {
    const [first] = state.groups;
    if (!first) throw rejected(`run ${state.run.id} has no work groups to probe`);
    return first;
  }
  const group = state.groups.find((candidate) => candidate.slug === slug);
  if (!group) throw rejected(`run ${state.run.id} has no work group \`${slug}\``);
  return group;
}

export function validateVariants(
  config: ResolvedConfig,
  pipeline: string,
  candidates: string[],
): void {
  if (!findPipeline(config, pipeline)) throw rejected(`unknown pipeline \`${pipeline}\``);
  for (const candidate of candidates) {
    const problem = checkVariant(config, pipeline, candidate);
    if (problem !== null) throw rejected(problem);
  }
}
