import type {
  ImprovementSettings,
  ImprovementSettingsView,
} from '../../../../../src/feature/swarm-config/types/index.ts';

export const policyGroups = {
  scope: [
    'projects',
    'pipelines',
    'changes',
    'history_window',
    'min_roots',
    'analysis_period',
    'cooldown',
    'agent',
    'provider',
    'model',
  ],
  analysis: [
    'cost',
    'tokens',
    'per_attempt_cost',
    'per_attempt_tokens',
    'attempts',
    'timeout',
    'concurrency',
  ],
  generation: [
    'cost',
    'tokens',
    'per_attempt_cost',
    'per_attempt_tokens',
    'attempts',
    'timeout',
    'concurrency',
  ],
  probes: ['per_root', 'per_experiment', 'per_window', 'concurrency'],
};
export const listFields = new Set(['projects', 'pipelines', 'changes']);
export const textFields = new Set(['agent', 'provider', 'model', 'mode']);
export function fieldValue(value: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (item, key) =>
        item && typeof item === 'object' ? (item as Record<string, unknown>)[key] : undefined,
      value,
    );
}
export function formatValue(value: unknown): string {
  return value === undefined || value === null
    ? '—'
    : Array.isArray(value)
      ? value.join(', ')
      : String(value);
}
export function effectiveValue(view: ImprovementSettingsView, path: string): unknown {
  return fieldValue(view.effective, path.includes('.') ? `limits.${path}` : path);
}
export function buildPatch(edits: Record<string, string>, invalid: string): ImprovementSettings {
  const patch: Record<string, unknown> = {};
  for (const [path, input] of Object.entries(edits)) {
    let value: unknown = input;
    if (listFields.has(path))
      value = input
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    else if (!textFields.has(path)) {
      value = input.trim() === '' ? NaN : Number(input);
      if (!Number.isFinite(value)) throw new Error(`${path}: ${invalid}`);
    }
    const [key, nested] = path.split('.');
    if (nested) ((patch[key!] ??= {}) as Record<string, unknown>)[nested] = value;
    else patch[key!] = value;
  }
  return patch as ImprovementSettings;
}
