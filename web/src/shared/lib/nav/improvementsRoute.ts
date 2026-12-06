import type { Route } from './route.ts';

export const IMPROVEMENT_PERIODS = ['30d', '7d', '90d', 'all'] as const;
export type ImprovementPeriod = (typeof IMPROVEMENT_PERIODS)[number];

export interface ImprovementFilters {
  project: string | null;
  pipeline: string | null;
  status: string | null;
  period: ImprovementPeriod;
  sourceRun: string | null;
  sourceTask: string | null;
  offset: number;
  limit: number;
}

const periodOf = (value: string | null | undefined): ImprovementPeriod =>
  IMPROVEMENT_PERIODS.find((period) => period === value) ?? '30d';

function integerOf(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const number = typeof value === 'number' ? value : Number(value ?? NaN);
  return Number.isSafeInteger(number) && number >= minimum && number <= maximum ? number : fallback;
}

/** The URL is the source of truth for list filters, including while viewing a detail. */
export function improvementFiltersOf(route: Route): ImprovementFilters {
  return {
    project: route.project || null,
    pipeline: route.pipeline || null,
    status: route.status || null,
    period: periodOf(route.period),
    sourceRun: route.sourceRun || null,
    sourceTask: route.sourceTask || null,
    offset: integerOf(route.offset, 0, 0, Number.MAX_SAFE_INTEGER),
    limit: integerOf(route.limit, 25, 1, 200),
  };
}

/** Open a list or detail without dropping the list's source context or page. */
export function improvementsRoute(
  filters: Partial<ImprovementFilters> = {},
  id: string | null = null,
): Route {
  return { view: 'improvements', run: id, group: null, step: null, tab: null, ...filters };
}

export function parseImprovementsRoute(parts: string[], params: URLSearchParams): Route {
  let id: string | null = null;
  try {
    id = parts[0] ? decodeURIComponent(parts[0]) : null;
  } catch {
    // An invalid encoded detail still opens the list rather than crashing the shell.
  }
  const route = improvementsRoute({}, id);
  for (const key of ['project', 'pipeline', 'status', 'sourceRun', 'sourceTask'] as const) {
    const value = params.get(key);
    if (value) route[key] = value;
  }
  if (params.has('period')) route.period = periodOf(params.get('period'));
  if (params.has('offset'))
    route.offset = integerOf(params.get('offset'), 0, 0, Number.MAX_SAFE_INTEGER);
  if (params.has('limit')) route.limit = integerOf(params.get('limit'), 25, 1, 200);
  return route;
}

export function formatImprovementsRoute(route: Route): string {
  const params = new URLSearchParams();
  const filters = improvementFiltersOf(route);
  for (const key of [
    'project',
    'pipeline',
    'status',
    'period',
    'sourceRun',
    'sourceTask',
  ] as const) {
    if (route[key] && filters[key]) params.set(key, filters[key]);
  }
  if (filters.offset > 0) params.set('offset', String(filters.offset));
  if (route.limit !== undefined) params.set('limit', String(filters.limit));
  const query = params.toString();
  const detail = route.run ? `/${encodeURIComponent(route.run)}` : '';
  return `#improvements${detail}${query ? `?${query}` : ''}`;
}
