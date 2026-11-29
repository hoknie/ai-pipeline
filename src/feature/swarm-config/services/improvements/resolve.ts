import { createHash } from 'node:crypto';
import type {
  ImprovementAvailability,
  ImprovementBudget,
  ImprovementPolicy,
  ImprovementScope,
  ImprovementSettings,
} from '../../types/improvements/index.ts';
import { IMPROVEMENT_MODES } from '../../types/improvements/index.ts';
import { validateImprovementSettings } from './schema.ts';

const budgetDefaults = (): ImprovementBudget => ({
  cost: 0,
  tokens: 0,
  per_attempt_cost: 0,
  per_attempt_tokens: 0,
  attempts: 1,
  timeout: 300,
  concurrency: 1,
});

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, field]) => [key, canonical(field)]),
    );
  return value;
}

/** Revision identifies the two significant sources and the exact requested scope. */
export function improvementRevision(
  global: unknown,
  project: unknown,
  scope: ImprovementScope,
): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical({ global, project, scope })))
    .digest('hex');
}

function boundedBudget(
  global: Partial<ImprovementBudget> = {},
  project: Partial<ImprovementBudget> = {},
): ImprovementBudget {
  const result = { ...budgetDefaults(), ...global };
  for (const key of Object.keys(result) as (keyof ImprovementBudget)[]) {
    if (project[key] !== undefined) result[key] = Math.min(result[key], project[key]);
  }
  return result;
}

function resolveSelection(global: ImprovementSettings, project: ImprovementSettings) {
  if (project.agent !== undefined && project.agent !== global.agent)
    return {
      agent: project.agent,
      provider: project.provider ?? null,
      model: project.model ?? null,
    };
  if (project.provider !== undefined && project.provider !== global.provider)
    return {
      agent: project.agent ?? global.agent ?? null,
      provider: project.provider,
      model: project.model ?? null,
    };
  return {
    agent: project.agent ?? global.agent ?? null,
    provider: project.provider ?? global.provider ?? null,
    model: project.model ?? global.model ?? null,
  };
}

/** Fail closed. A project may only narrow explicit global permission, never inherit consent. */
export function resolveImprovementPolicy(
  global: ImprovementSettings = {},
  project: ImprovementSettings = {},
  scope: ImprovementScope = { level: 'global' },
  availability?: ImprovementAvailability,
  purpose: 'analysis' | 'detection' = 'analysis',
): ImprovementPolicy {
  const globalResult = validateImprovementSettings(global);
  const projectResult = validateImprovementSettings(project);
  const errors = [...globalResult.errors, ...projectResult.errors];
  const revision = improvementRevision(global, project, scope);
  if (errors.length) {
    const policy = resolveImprovementPolicy({}, {}, scope);
    return {
      ...policy,
      revision,
      unavailableReason: {
        code: 'invalid_policy',
        message: errors[0]?.message,
        field: errors[0]?.path,
      },
    };
  }
  global = globalResult.settings;
  project = projectResult.settings;
  const intersect = <T extends string>(g: T[] = [], p?: T[]) =>
    p === undefined ? [...g] : g.filter((v) => p.includes(v));
  const bound = (
    key: 'history_window' | 'min_roots' | 'analysis_period' | 'cooldown',
    fallback: number,
  ) => {
    const value = global[key] ?? fallback;
    return project[key] === undefined
      ? value
      : (key === 'history_window' ? Math.min : Math.max)(value, project[key]);
  };
  const mode =
    IMPROVEMENT_MODES[
      Math.min(
        IMPROVEMENT_MODES.indexOf(global.mode ?? 'off'),
        IMPROVEMENT_MODES.indexOf(project.mode ?? 'off'),
      )
    ] ?? 'off';
  const selection = resolveSelection(global, project);
  const probes = boundedProbes(global, project);
  const policy: ImprovementPolicy = {
    mode,
    scope,
    revision,
    origins: {},
    unavailableReason: null,
    limits: {
      analysis: boundedBudget(global.analysis, project.analysis),
      generation: boundedBudget(global.generation, project.generation),
      probes,
    },
    history_window: bound('history_window', 604800),
    min_roots: bound('min_roots', 2),
    analysis_period: bound('analysis_period', 3600),
    cooldown: bound('cooldown', 86400),
    ...selection,
    projects: intersect(global.projects, project.projects),
    pipelines: intersect(global.pipelines, project.pipelines),
    changes: intersect(global.changes, project.changes),
  };
  explainOrigins(policy, global, project);
  explainAvailability(policy, global, project, availability, purpose);
  return policy;
}

function boundedProbes(global: ImprovementSettings, project: ImprovementSettings) {
  return {
    per_root: Math.min(12, global.probes?.per_root ?? 12, project.probes?.per_root ?? 12),
    per_experiment: Math.min(
      12,
      global.probes?.per_experiment ?? 12,
      project.probes?.per_experiment ?? 12,
    ),
    per_window: Math.min(24, global.probes?.per_window ?? 24, project.probes?.per_window ?? 24),
    concurrency: Math.min(
      global.probes?.concurrency ?? 1,
      project.probes?.concurrency ?? global.probes?.concurrency ?? 1,
    ),
  };
}

function explainOrigins(
  policy: ImprovementPolicy,
  global: ImprovementSettings,
  project: ImprovementSettings,
): void {
  const record = (key: string, g: unknown, p: unknown) => {
    policy.origins[key] =
      g === undefined && p === undefined
        ? ['default']
        : [
            ...(g === undefined ? [] : ['global' as const]),
            ...(p === undefined ? [] : ['project' as const]),
          ];
  };
  for (const key of [
    'mode',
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
  ] as const)
    record(key, global[key], project[key]);
  if (project.agent !== undefined && project.agent !== global.agent) {
    policy.origins.agent = ['project'];
    policy.origins.provider = ['project'];
    policy.origins.model = ['project'];
  } else if (project.provider !== undefined && project.provider !== global.provider) {
    policy.origins.provider = ['project'];
    policy.origins.model = ['project'];
  }
  for (const section of ['analysis', 'generation', 'probes'] as const) {
    for (const key of Object.keys(policy.limits[section])) {
      const g = global[section] as Record<string, number> | undefined;
      const p = project[section] as Record<string, number> | undefined;
      record(`${section}.${key}`, g?.[key], p?.[key]);
    }
  }
}

function explainAvailability(
  policy: ImprovementPolicy,
  global: ImprovementSettings,
  project: ImprovementSettings,
  availability?: ImprovementAvailability,
  purpose: 'analysis' | 'detection' = 'analysis',
): void {
  const refuse = (code: string, scope?: 'global' | 'project' | 'pipeline', field?: string) => {
    policy.unavailableReason = { code, ...(scope ? { scope } : {}), ...(field ? { field } : {}) };
    policy.mode = 'off';
  };
  if (!global.mode || global.mode === 'off') return refuse('global_disabled', 'global');
  if (!project.mode || project.mode === 'off') return refuse('project_consent_required', 'project');
  if (policy.scope.level === 'global') return refuse('project_required', 'project');
  if (!policy.projects.includes(policy.scope.repository))
    return refuse('project_excluded', 'project');
  if (
    policy.pipelines.length === 0 ||
    (policy.scope.pipeline && !policy.pipelines.includes(policy.scope.pipeline))
  )
    return refuse('pipeline_excluded', 'pipeline');
  // Consent and source scope authorize only cheap evidence collection. Paid stages
  // still use the full resolver and retain their refusal reason in the detector.
  if (purpose === 'detection') return;
  if (
    !policy.agent ||
    !policy.model ||
    !availability ||
    !availability({ agent: policy.agent, provider: policy.provider, model: policy.model })
  )
    return refuse('model_unavailable');
  const stages =
    policy.mode === 'automatic_probes'
      ? (['analysis', 'generation'] as const)
      : (['analysis'] as const);
  for (const stage of stages) {
    for (const key of [
      'cost',
      'tokens',
      'per_attempt_cost',
      'per_attempt_tokens',
      'concurrency',
    ] as const)
      if (policy.limits[stage][key] === 0)
        return refuse('budget_exhausted', undefined, `${stage}.${key}`);
  }
  if (policy.mode === 'automatic_probes' && policy.changes.length === 0)
    return refuse('changes_excluded');
  if (
    policy.mode === 'automatic_probes' &&
    Object.values(policy.limits.probes).some((value) => value === 0)
  )
    return refuse('probe_limit_exhausted');
}
