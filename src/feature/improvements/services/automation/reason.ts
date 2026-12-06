import type { ImprovementReason } from '../../types/index.ts';

export function reasonText(reason: ImprovementReason): string {
  const parts = [reason.code, ...(reason.scope === undefined ? [] : [reason.scope])];
  for (const key of ['limit', 'used', 'requested'] as const)
    if (reason[key] !== undefined) parts.push(`${key} ${reason[key]}`);
  return parts.join(' ');
}
