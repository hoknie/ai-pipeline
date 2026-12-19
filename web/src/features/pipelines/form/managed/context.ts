import type { ConfigEditorResponse } from '../../../../shared/api/types.ts';
import { record, type StepDraft } from '../steps/draft.ts';
import { EXECUTOR_FIELDS, type OverrideDraft } from '../variants/variantDraft.ts';

export const MANAGED_KEY = 'managed_implementation';

export function withManaged(override: OverrideDraft, value: unknown): OverrideDraft {
  const extra = { ...override.extra };
  if (value === undefined) delete extra[MANAGED_KEY];
  else extra[MANAGED_KEY] = value;
  return { ...override, extra };
}

export function catalogOf(steps: StepDraft[], step: StepDraft) {
  const reviewer = steps.find(
    (candidate) => candidate.gotoKey === step.key && 'review' in candidate,
  );
  if (!reviewer) return null;
  const review = record(reviewer.review);
  const list = record(review.verification).checks;
  const required = strings(review.required_checks);
  const catalog = Array.isArray(list) ? list.map(record) : [];
  const checks = (scope: 'target' | 'final') =>
    catalog.flatMap((row) =>
      row.scope === scope && typeof row.id === 'string' && typeof row.command === 'string'
        ? [{ id: row.id, label: row.command }]
        : [],
    );
  return {
    target: checks('target'),
    final: checks('final').filter((row) => required.includes(row.label)),
  };
}

export function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

export const numericDraft = (value: string) => (/^\d+$/.test(value) ? Number(value) : value);

export const defaultLimits = {
  attemptTimeoutMs: 300_000,
  minAttemptMs: 5_000,
  maxContinuations: 0,
  unitWallMs: 600_000,
  unitTokens: 100_000,
  stepWallMs: 1_800_000,
  stepAgentMs: 1_200_000,
  stepTokens: 300_000,
};

export function activated(inherited: unknown) {
  if (inherited && typeof inherited === 'object') return structuredClone(inherited);
  return { v: 1, mode: 'units', criteria: [], targetChecks: [], limits: { ...defaultLimits } };
}

export function runtimeIssue(view: ConfigEditorResponse, slug: string, override: OverrideDraft) {
  const specialist = view.specialists.find((item) => item.slug === slug);
  const supported = (runtime: unknown) => {
    if (runtime !== 'claude' && runtime !== 'opencode') return false;
    // The settings editor uses false for the automatic (unset) default as well.
    const setting = view.settings.find(
      (candidate) => candidate.path === `runtimes.${runtime}.enabled`,
    );
    return (setting?.written.project ?? setting?.written.global) !== false;
  };
  const exec = EXECUTOR_FIELDS.some((field) => override[field] !== undefined);
  const chain = override.runtimeChain ?? (!exec ? specialist?.raw.runtime_chain : undefined);
  if (!chain)
    return supported(override.runtime ?? specialist?.effective?.runtime)
      ? null
      : { kind: 'runtime' as const };
  const raw = view.chains.find((item) => item.slug === chain)?.raw;
  const defaultProvider = view.settings.find((item) => item.path === 'default_provider')?.value;
  const pin =
    typeof defaultProvider === 'string' &&
    view.providers.some((item) => item.slug === defaultProvider && item.effective?.enabled)
      ? defaultProvider
      : null;
  const routes = chainRoutes(raw);
  const eligible = pin ? routes.filter((route) => route.provider === pin) : routes;
  if (eligible.length === 0 && pin) return { kind: 'pin' as const, pin };
  return !eligible.length || eligible.some((route) => !supported(route.runtime))
    ? { kind: 'runtime' as const }
    : null;
}

function chainRoutes(raw: Record<string, unknown> | undefined) {
  if (!raw || raw.enabled === false) return [];
  const routes = Array.isArray(raw.runtimes)
    ? raw.runtimes.map(record)
    : Object.entries(record(raw.runtimes)).map(
        ([provider, row]) => ({ ...record(row), provider }) as Record<string, unknown>,
      );
  return routes.filter((row) => row.enabled !== false);
}
