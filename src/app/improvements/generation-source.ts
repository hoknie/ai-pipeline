import { readFileSync } from 'node:fs';
import type { AgentsService } from '../../feature/agents/services/index.ts';
import {
  candidateDigest,
  candidateSnapshot,
  type ConfigService,
} from '../../feature/swarm-config/services/index.ts';
import {
  RUNTIMES,
  type ImprovementCandidateSkill,
  type ResolvedConfig,
  type Specialist,
} from '../../feature/swarm-config/types/index.ts';
import { findExecutable } from '../../platform/process/index.ts';
import { rejected } from '../../platform/errors/index.ts';

interface Dependencies {
  config: ConfigService;
  agents: AgentsService;
}

/** The same synchronous capture is used at discovery, before generation and before publication. */
export function readGenerationSource({ config, agents }: Dependencies, repository: string) {
  const skills = readGenerationSkills({ config, agents }, repository);
  const baseline = config.improvementBaseline(repository, skills);
  const sourceVersions = {
    ...baseline.sourceVersions,
    'skills:manifest': candidateDigest(candidateSnapshot(skills)),
  };
  return { ...baseline, sourceVersions, skills };
}

export function readGenerationSkills({ config, agents }: Dependencies, repository: string) {
  const catalog = agents.catalog(repository, config.home());
  const skills: ImprovementCandidateSkill[] = [];
  for (const runtime of RUNTIMES) {
    const seen = new Map<string, string>();
    for (const entry of catalog[runtime].skills) {
      if (!entry.file) continue;
      const previous = seen.get(entry.name);
      if (previous && previous !== entry.file)
        throw rejected(`ambiguous local skill reference: ${runtime}/${entry.name}`);
      if (previous) continue;
      seen.set(entry.name, entry.file);
      const content = readFileSync(entry.file, 'utf8');
      skills.push({
        name: entry.name,
        runtime,
        path: entry.file,
        content,
        digest: candidateDigest(content),
      });
    }
  }
  return skills;
}

/** Fresh availability of execution models, not the separate model of the generator. */
export async function prepareGenerationModels(
  { config, agents }: Dependencies,
  repository: string,
) {
  const loaded = config.load(repository);
  const catalogs = await agents.models(repository, loaded.runtimes, true);
  return (specialist: Specialist, snapshot: ResolvedConfig): boolean => {
    // Chains and implicit models cannot prove a fixed executable dependency in this version.
    if (specialist.runtimeChain || !specialist.model) return false;
    const runtime = specialist.runtime;
    if (
      !agents.isEnabled(runtime, snapshot.runtimes) ||
      findExecutable(
        agents.commandFor(runtime, snapshot.runtimes),
        snapshot.runtimes[runtime].env.PATH ?? agents.environment.PATH,
      ) === null
    )
      return false;
    const catalog = catalogs[runtime];
    return catalog.error === null && catalog.models.some((model) => model.id === specialist.model);
  };
}
