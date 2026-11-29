import { readLevel } from '../../repositories/config-files.ts';
import { assembleLevel, resolveLevels } from '../assemble.ts';
import { mergeConfigs } from '../../types/merge.ts';
import type { ConfigPaths } from '../../types/levels.ts';
import { candidateDigest, candidateSnapshot } from './candidate-safety.ts';

/** Read-only capture of the same two levels as the ordinary configuration loader. */
export function loadImprovementBaseline(paths: ConfigPaths) {
  const globalFiles = readLevel(paths.global);
  const projectFiles = readLevel(paths.project);
  const global = assembleLevel(globalFiles);
  const project = assembleLevel(projectFiles);
  const loaded = resolveLevels(global, project);
  const tree = mergeConfigs(global.tree, project.tree);
  const sources = [globalFiles, projectFiles].flatMap((level) => [
    ...(level.settings ? [level.settings] : []),
    ...level.specialists,
    ...level.chains,
    ...level.providers,
    ...level.pipelines,
    ...level.actions,
  ]);
  const sourceVersions = Object.fromEntries(
    sources.map((source) => [source.path, candidateDigest(source.text ?? '')]),
  );
  sourceVersions['config:manifest'] = candidateDigest(candidateSnapshot(sourceVersions));
  return { tree, config: loaded.config, sourceVersions };
}
