import { ConfigLoadError, type FieldError } from '../../types/errors.ts';
import { isMapping } from '../../types/merge.ts';
import { RUNTIMES } from '../../types/specialist.ts';
import { IMPROVEMENT_MODES, type ImprovementSettings } from '../../types/improvements/index.ts';

const budget = {
  cost: 'number',
  tokens: 'counter',
  per_attempt_cost: 'number',
  per_attempt_tokens: 'counter',
  attempts: 'positiveCounter',
  timeout: 'duration',
  concurrency: 'counter',
};
const fields = {
  mode: IMPROVEMENT_MODES,
  projects: 'strings',
  pipelines: 'strings',
  changes: 'changes',
  history_window: 'duration',
  min_roots: 'roots',
  analysis_period: 'duration',
  cooldown: 'duration',
  agent: RUNTIMES,
  provider: 'string',
  model: 'string',
  analysis: budget,
  generation: budget,
  probes: {
    per_root: 'counter',
    per_experiment: 'counter',
    per_window: 'counter',
    concurrency: 'counter',
  },
};

function check(value: unknown, rule: unknown, path: string, errors: FieldError[]): void {
  const fail = (message: string) => errors.push({ path, message });
  if (Array.isArray(rule)) {
    if (!rule.includes(value)) fail(`must be one of ${rule.join(', ')}`);
  } else if (isMapping(rule)) {
    if (!isMapping(value)) {
      fail('must be a mapping');
      return;
    }
    for (const [key, field] of Object.entries(value)) {
      if (!Object.hasOwn(rule, key))
        errors.push({ path: `${path}.${key}`, message: 'unknown field' });
      else check(field, rule[key], `${path}.${key}`, errors);
    }
  } else if (rule === 'strings' || rule === 'changes') {
    if (!Array.isArray(value)) {
      fail('must be a list');
      return;
    }
    value.forEach((item, index) => {
      if (
        typeof item !== 'string' ||
        item.trim() === '' ||
        (rule === 'changes' && !['additional_prompt', 'skill_reference'].includes(item))
      )
        errors.push({
          path: `${path}[${index}]`,
          message:
            rule === 'changes'
              ? 'must be additional_prompt or skill_reference'
              : 'must be a nonempty string',
        });
    });
  } else if (rule === 'string') {
    if (typeof value !== 'string' || value.trim() === '') fail('must be a nonempty string');
  } else {
    const minimum = rule === 'roots' ? 2 : rule === 'positiveCounter' ? 1 : 0;
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < minimum ||
      (rule === 'duration' && value === 0) ||
      (rule !== 'number' && rule !== 'duration' && !Number.isSafeInteger(value))
    )
      fail(
        `must be a finite ${rule === 'number' || rule === 'duration' ? 'number' : 'safe integer'} >= ${minimum}`,
      );
  }
}

/** A strict boundary schema shared by YAML and the editor; no coercion or ignored keys. */
export function validateImprovementSettings(value: unknown): {
  settings: ImprovementSettings;
  errors: FieldError[];
} {
  const errors: FieldError[] = [];
  check(value, fields, 'swarm.improvements', errors);
  if (errors.length) return { settings: {}, errors };
  const settings = { ...(value as ImprovementSettings) };
  for (const key of ['projects', 'pipelines'] as const)
    if (settings[key]) settings[key] = settings[key].map((item) => item.trim());
  for (const key of ['provider', 'model'] as const)
    if (settings[key] !== undefined) settings[key] = settings[key].trim();
  return { settings, errors };
}

export const improvementSettingsSchema = {
  safeParse(value: unknown) {
    const { settings, errors } = validateImprovementSettings(value);
    return errors.length === 0
      ? { success: true as const, data: settings }
      : { success: false as const, error: { issues: errors } };
  },
  parse(value: unknown): ImprovementSettings {
    const result = validateImprovementSettings(value);
    if (result.errors.length) throw new ConfigLoadError({ kind: 'invalid', errors: result.errors });
    return result.settings;
  },
};
