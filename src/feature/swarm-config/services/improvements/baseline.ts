import type { ConfigPaths } from '../../types/levels.ts';
import { captureConfigSources } from '../load.ts';

/** Read-only capture of the same two levels as the ordinary configuration loader. */
export function loadImprovementBaseline(paths: ConfigPaths) {
  return captureConfigSources(paths).baseline;
}
