import type { Group } from '../../types/index.ts';

/** One coverage row per accepted unit keeps the final review within the 50-row limit.
 * Its evidence retains the individual case IDs and observations for inspection. */
export function aggregateImplementation(group: Group, receiptIds: string[], cases: boolean) {
  const units = group.unitPlan!.units.map((unit) => ({
    unit,
    report: group.attempts.find((a) => a.seq === unit.handoff?.seq)?.report?.implementation,
  }));
  return {
    ...(cases
      ? {
          risks: units.map(({ unit, report }, index) => ({
            id: 'unit-' + (index + 1),
            scenario: unit.unitId,
            expected: unit.criteria.join(' / '),
            evidence: JSON.stringify(report?.risks ?? []),
          })),
        }
      : {}),
    files: [...new Set(units.flatMap(({ report }) => report?.files ?? []))],
    resolutions: units.flatMap(({ report }) => report?.resolutions ?? []),
    checks: receiptIds.map((receiptId) => ({ receiptId })),
  };
}
