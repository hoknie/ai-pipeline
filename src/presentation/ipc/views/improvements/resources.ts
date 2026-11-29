import type {
  AgentBudgetReservation,
  BudgetStage,
} from '../../../../feature/improvements/types/index.ts';
import type { ImprovementResourcesView } from '../../contract/index.ts';

/** Partial measurements stay unknown; no conversion between cost and tokens. */
export function improvementResources(
  reservations: AgentBudgetReservation[],
): ImprovementResourcesView {
  const usage = (stage: BudgetStage) => {
    const rows = reservations.filter((entry) => entry.stage === stage);
    const sum = (key: 'reserved' | 'reservedTokens' | 'measured' | 'measuredTokens') =>
      rows.reduce((total, row) => total + (row[key] ?? 0), 0);
    const unknown = rows.filter((row) => row.measured === null).length;
    const unknownTokens = rows.filter((row) => row.measuredTokens === null).length;
    return {
      reserved: sum('reserved'),
      reservedTokens: rows.some((row) => row.reservedTokens === null)
        ? null
        : sum('reservedTokens'),
      measured: unknown > 0 ? null : sum('measured'),
      measuredTokens: unknownTokens > 0 ? null : sum('measuredTokens'),
      unknown,
      unknownTokens,
    };
  };
  return { reservations, usage: { analysis: usage('analysis'), generation: usage('generation') } };
}
