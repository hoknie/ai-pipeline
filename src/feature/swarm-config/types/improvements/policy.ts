import type { Runtime } from '../specialist.ts';

export const IMPROVEMENT_MODES = ['off', 'proposals', 'automatic_probes'] as const;
export type ImprovementMode = (typeof IMPROVEMENT_MODES)[number];
export interface ImprovementBudget {
  cost: number;
  tokens: number;
  per_attempt_cost: number;
  per_attempt_tokens: number;
  attempts: number;
  timeout: number;
  concurrency: number;
}
export interface ImprovementSettings {
  mode?: ImprovementMode;
  projects?: string[];
  pipelines?: string[];
  changes?: ('additional_prompt' | 'skill_reference')[];
  history_window?: number;
  min_roots?: number;
  analysis_period?: number;
  cooldown?: number;
  agent?: Runtime;
  provider?: string;
  model?: string;
  analysis?: Partial<ImprovementBudget>;
  generation?: Partial<ImprovementBudget>;
  probes?: Partial<{
    per_root: number;
    per_experiment: number;
    per_window: number;
    concurrency: number;
  }>;
}
export type ImprovementScope =
  { level: 'global' } | { level: 'project'; repository: string; pipeline?: string };
export interface ImprovementSettingsRequest {
  scope: ImprovementScope;
  patch: ImprovementSettings;
  expectedRevision: string;
  reset?: string[];
}
export interface ImprovementReason {
  code: string;
  message?: string;
  scope?: 'global' | 'project' | 'pipeline';
  field?: string;
}
export interface ImprovementPolicy {
  mode: ImprovementMode;
  scope: ImprovementScope;
  limits: {
    analysis: ImprovementBudget;
    generation: ImprovementBudget;
    probes: { per_root: number; per_experiment: number; per_window: number; concurrency: number };
  };
  history_window: number;
  min_roots: number;
  analysis_period: number;
  cooldown: number;
  agent: Runtime | null;
  provider: string | null;
  model: string | null;
  projects: string[];
  pipelines: string[];
  changes: ('additional_prompt' | 'skill_reference')[];
  origins: Record<string, ('default' | 'global' | 'project')[]>;
  unavailableReason: ImprovementReason | null;
  revision: string;
}
export interface ImprovementSettingsView {
  quotas?: import('./quotas.ts').ImprovementQuota[];
  raw: ImprovementSettings;
  global: ImprovementSettings;
  project: ImprovementSettings;
  effective: ImprovementPolicy;
  revision: string;
  origins: ImprovementPolicy['origins'];
  reason: ImprovementReason | null;
}
export type ImprovementAvailability = (selection: {
  agent: Runtime;
  provider: string | null;
  model: string;
}) => boolean;
