import { join } from 'node:path';
import { listYaml, readYaml } from '../../repositories/config-files.ts';
import { ConfigLoadError } from '../../types/errors.ts';
import type { ConfigPaths } from '../../types/levels.ts';
import { isMapping } from '../../types/merge.ts';
import type {
  ImprovementAvailability,
  ImprovementScope,
  ImprovementSettings,
  ImprovementSettingsView,
} from '../../types/improvements/index.ts';
import { resolveImprovementPolicy } from './resolve.ts';
import { improvementSettingsSchema } from './schema.ts';
import { improvementSourcesCoincide } from './sources.ts';

function readSettings(directory: string): ImprovementSettings {
  const files = listYaml(directory, 'settings');
  if (files.length > 1)
    throw new ConfigLoadError({
      kind: 'invalid',
      errors: [{ path: 'swarm.improvements', message: 'settings defined by two files' }],
    });
  if (!files[0]) return {};
  const { value } = readYaml(join(directory, files[0]));
  if (value === undefined) return {};
  if (!isMapping(value))
    throw new ConfigLoadError({
      kind: 'invalid',
      errors: [{ path: 'swarm.improvements', message: 'settings must be a mapping' }],
    });
  return improvementSettingsSchema.parse(
    Object.hasOwn(value, 'improvements') ? value.improvements : {},
  );
}

export function loadImprovementSettings(
  paths: ConfigPaths,
  scope: ImprovementScope,
  availability?: ImprovementAvailability,
  purpose: 'analysis' | 'detection' = 'analysis',
): ImprovementSettingsView {
  let global: ImprovementSettings = {};
  let project: ImprovementSettings = {};
  try {
    global = readSettings(paths.global.directory);
    if (scope.level === 'project' && !improvementSourcesCoincide(paths))
      project = readSettings(paths.project.directory);
    const effective = resolveImprovementPolicy(global, project, scope, availability, purpose);
    return {
      raw: scope.level === 'global' ? global : project,
      global,
      project,
      effective,
      revision: effective.revision,
      origins: effective.origins,
      reason: effective.unavailableReason,
    };
  } catch (error) {
    if (!(error instanceof ConfigLoadError)) throw error;
    const effective = resolveImprovementPolicy({}, {}, scope);
    effective.unavailableReason = { code: 'invalid_policy', message: error.message };
    // Invalid content never becomes an editable permissive default with a valid revision.
    effective.revision = '';
    return {
      raw: {},
      global,
      project,
      effective,
      revision: '',
      origins: effective.origins,
      reason: effective.unavailableReason,
    };
  }
}
