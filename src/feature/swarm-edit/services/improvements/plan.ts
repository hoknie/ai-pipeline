import { join } from 'node:path';
import {
  improvementSettingsSchema,
  improvementSourcesCoincide,
  loadImprovementSettings,
  parseYaml,
} from '../../../swarm-config/services/index.ts';
import {
  isMapping,
  type ConfigPaths,
  type ImprovementSettingsRequest,
} from '../../../swarm-config/types/index.ts';
import { readText, revisionOf, settingsFile } from '../../repositories/documents.ts';
import type { EditPlan } from '../../types/editor.ts';
import { editImprovementSetting, resetImprovementSettings } from './patch.ts';

/** Patch one level only. Both policy revision and YAML are checked before any write. */
export function planImprovements(
  paths: ConfigPaths,
  request: ImprovementSettingsRequest,
): EditPlan {
  const file = settingsFile(paths, request.scope.level);
  const invalid = (message: string): EditPlan => ({
    ok: false,
    reason: 'invalid',
    errors: [{ file, path: 'swarm.improvements', message }],
  });
  if (request.scope.level === 'project' && improvementSourcesCoincide(paths))
    return invalid('project settings must be separate from global settings');
  const sources = (['global', 'project'] as const)
    .filter((level) => level === 'global' || request.scope.level === 'project')
    .flatMap((level) =>
      ['settings.yaml', 'settings.yml'].map((name) => {
        const file = join(paths[level].directory, name);
        return { file, revision: revisionOf(readText(file)) };
      }),
    );
  const parsed = improvementSettingsSchema.safeParse(request.patch);
  if (!parsed.success)
    return {
      ok: false,
      reason: 'invalid',
      errors: parsed.error.issues.map((error) => ({ file, ...error })),
    };
  const currentSettings = loadImprovementSettings(paths, request.scope);
  if (currentSettings.reason?.code === 'invalid_policy')
    return invalid(currentSettings.reason.message ?? 'invalid policy');
  if (currentSettings.revision !== request.expectedRevision)
    return {
      ok: false,
      reason: 'conflict',
      message: 'improvement policy was changed after it was read',
    };
  const current = readText(file);
  const reset = resetImprovementSettings(current, request.reset ?? [], parsed.data);
  if (!reset.ok) return invalid(reset.message);
  let text = reset.text;
  // A nested patch retains the other keys of its budget, never replaces a neighbouring section.
  for (const [key, value] of Object.entries(parsed.data)) {
    if (isMapping(value)) {
      for (const [nested, field] of Object.entries(value))
        text = editImprovementSetting(text, `improvements.${key}.${nested}`, field as number);
    } else text = editImprovementSetting(text, `improvements.${key}`, value);
  }
  const written = text ?? '{}\n';
  const root = parseYaml(written, file);
  if (!isMapping(root)) return invalid('settings must be a mapping');
  const checked = improvementSettingsSchema.safeParse(root.improvements ?? {});
  if (!checked.success)
    return {
      ok: false,
      reason: 'invalid',
      errors: checked.error.issues.map((error) => ({ file, ...error })),
    };
  return { ok: true, file, text: written, revision: revisionOf(written), sources };
}
