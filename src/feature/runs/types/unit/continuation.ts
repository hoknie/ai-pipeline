import { rejected } from '../../../../platform/errors/index.ts';
import type { SingleUnitDescriptor } from './model.ts';

/** Creation-only policy; P.3 input support alone never enables implementation continuation. */
export interface ImplementationContinuation {
  v: 1;
  automatic: boolean;
  attemptTimeoutMs: number;
  maxContinuations: number;
  minAttemptMs: number;
  unitWallMs: number;
  unitTokens: number;
  stepWallMs: number;
  stepAgentMs: number;
  stepTokens: number;
}

export function checkedImplementationContinuation(
  value: ImplementationContinuation | null | undefined,
  singleUnit: SingleUnitDescriptor | null | undefined,
  envelope: { version: 1 } | null | undefined,
): ImplementationContinuation | null {
  if (value == null) return null;
  if (value.v !== 1) throw rejected('implementationContinuation.v must be 1');
  if (typeof value.automatic !== 'boolean')
    throw rejected('implementationContinuation.automatic must be a boolean');
  const limits = [
    'attemptTimeoutMs',
    'maxContinuations',
    'minAttemptMs',
    'unitWallMs',
    'unitTokens',
    'stepWallMs',
    'stepAgentMs',
    'stepTokens',
  ] as const;
  const fields = new Set<string>(['v', 'automatic', ...limits]);
  for (const field of Object.keys(value)) {
    if (!fields.has(field)) throw rejected(`implementationContinuation.${field} is unknown`);
  }
  for (const field of limits) {
    if (!Number.isSafeInteger(value[field]) || value[field] < 0)
      throw rejected(`implementationContinuation.${field} must be a nonnegative safe integer`);
  }
  if (value.minAttemptMs === 0 || value.minAttemptMs > value.attemptTimeoutMs)
    throw rejected(
      'implementationContinuation.minAttemptMs must be positive and no greater than attemptTimeoutMs',
    );
  if (!singleUnit) throw rejected('implementationContinuation.singleUnit is required');
  if (envelope?.version !== 1)
    throw rejected('implementationContinuation.continuationEnvelope requires version 1');
  return structuredClone(value);
}
