import type { ConfigService } from '../../../feature/swarm-config/services/index.ts';
import type { ImprovementQuota } from '../../../feature/swarm-config/types/index.ts';
import type { AgentBudgetService } from '../../../feature/improvements/services/index.ts';
import type { RunsServices } from '../../../feature/runs/services/index.ts';

function remainingBudget(used: number, limit: number, unit: 'cost' | 'tokens' | 'slots') {
  // Match the budget owner's decimal-cost precision; token and slot counts stay exact.
  const precision = unit === 'cost' ? Number.EPSILON * Math.max(used, limit) * 4 : 0;
  return limit - used > precision ? limit - used : 0;
}

function nextBudgetRelease(
  expirations: { at: number; cost: number; tokens: number }[],
  used: number,
  limit: number,
  unit: 'cost' | 'tokens' | 'slots',
): number | null {
  if (unit === 'slots') return null;
  for (const expiry of expirations) {
    const released = expiry[unit];
    used -= released;
    // Zero-charge attempts cannot release this unit. Over-limit usage may
    // require several expirations before there is any usable headroom.
    if (released > 0 && remainingBudget(used, limit, unit) > 0) return expiry.at;
  }
  return null;
}

export function improvementQuotas(
  config: ConfigService,
  budget: Pick<AgentBudgetService, 'quotaUsage'>,
  runs: RunsServices,
  now: () => number,
) {
  return (repository?: string, pipeline?: string): ImprovementQuota[] => {
    const global = config.improvementSettings({ level: 'global' }).effective.limits;
    const project = repository
      ? config.resolveImprovementPolicy(repository, pipeline).limits
      : global;
    const result: ImprovementQuota[] = [];
    for (const scope of (repository ? ['global', 'project'] : ['global']) as (
      'global' | 'project'
    )[]) {
      const target = scope === 'global' ? null : repository!;
      const limits = scope === 'global' ? global : project;
      for (const stage of ['analysis', 'generation'] as const) {
        const usage = budget.quotaUsage(stage, now(), target);
        for (const unit of ['cost', 'tokens', 'slots'] as const) {
          const limit =
            unit === 'slots'
              ? limits[stage].concurrency
              : unit === 'cost'
                ? limits[stage].cost
                : limits[stage].tokens;
          const used =
            unit === 'slots' ? usage.active : unit === 'cost' ? usage.charged : usage.chargedTokens;
          const unknown = unit === 'tokens' && usage.unboundedTokens > 0;
          const remaining = unknown ? null : remainingBudget(used, limit, unit);
          const nextAt = unknown ? null : nextBudgetRelease(usage.expirations, used, limit, unit);
          result.push({
            stage,
            scope,
            unit,
            window: unit === 'slots' ? 'active' : '24h',
            limit,
            reserved:
              unit === 'slots'
                ? usage.active
                : unit === 'cost'
                  ? usage.reserved
                  : unknown
                    ? null
                    : usage.reservedTokens,
            measured:
              unit === 'slots' ? null : unit === 'cost' ? usage.measured : usage.measuredTokens,
            remaining,
            nextAt,
            reason: unknown ? 'measurement_unknown' : remaining === 0 ? 'quota_exhausted' : null,
          });
        }
      }
      const probes = runs.probes.quotaUsage(target);
      for (const unit of ['runs', 'slots'] as const) {
        const limit =
          unit === 'runs'
            ? Math.min(limits.probes.per_window, probes.windowLimit)
            : limits.probes.concurrency;
        const reserved = unit === 'runs' ? probes.runs : probes.active;
        result.push({
          stage: 'probes',
          scope,
          unit,
          window: unit === 'runs' ? '24h' : 'active',
          limit,
          reserved,
          measured: null,
          remaining: Math.max(0, limit - reserved),
          // With a reduced policy limit the first historical expiry need not
          // restore headroom. The aggregate owner API cannot prove when it will.
          nextAt: unit === 'runs' && reserved <= limit ? probes.nextAt : null,
          reason: reserved >= limit ? 'quota_exhausted' : null,
        });
      }
    }
    return result;
  };
}
