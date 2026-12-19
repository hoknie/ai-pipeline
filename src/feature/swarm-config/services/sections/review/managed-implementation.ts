import {
  MANAGED_LIMITS,
  type ManagedImplementationLimits,
  type ManagedImplementationTemplate,
} from '../../../types/managed/implementation.ts';
import {
  addError,
  readEntries,
  readInteger,
  readMapping,
  readStrings,
  type ValidateContext,
} from '../../validate-context.ts';

function list(ctx: ValidateContext, value: unknown, path: string, maxLength: number): string[] {
  const values = readStrings(ctx, value, path).map((text) => text.trim());
  if (!values.length || values.length > 50 || new Set(values).size !== values.length)
    addError(ctx, path, 'must contain 1 to 50 distinct entries');
  if (values.some((text) => text.length > maxLength))
    addError(ctx, path, `each entry must be at most ${maxLength} characters`);
  return values;
}

function limitsOf(ctx: ValidateContext, raw: unknown, path: string): ManagedImplementationLimits {
  const mapping = readMapping(ctx, raw, path) ?? {};
  readEntries(ctx, mapping, path, [...MANAGED_LIMITS]);
  const limits = {} as ManagedImplementationLimits;
  for (const key of MANAGED_LIMITS)
    limits[key] =
      readInteger(ctx, mapping[key], `${path}.${key}`, [0, Number.MAX_SAFE_INTEGER]) ?? 0;
  if (limits.minAttemptMs === 0 || limits.minAttemptMs > limits.attemptTimeoutMs)
    addError(ctx, `${path}.minAttemptMs`, 'must be positive and no greater than attemptTimeoutMs');
  return limits;
}

function escalationOf(ctx: ValidateContext, raw: unknown, path: string, known: string[]) {
  const mapping = readMapping(ctx, raw, path);
  if (!mapping) return;
  readEntries(ctx, mapping, path, ['candidates', 'maxPerUnit', 'maxPerStep']);
  const candidates = list(ctx, mapping.candidates, `${path}.candidates`, 200);
  for (const candidate of candidates)
    if (!known.includes(candidate))
      addError(ctx, `${path}.candidates`, `unknown specialist \`${candidate}\``);
  const bound = (key: string) =>
    readInteger(ctx, mapping[key], `${path}.${key}`, [0, Number.MAX_SAFE_INTEGER]) ?? 0;
  return { candidates, maxPerUnit: bound('maxPerUnit'), maxPerStep: bound('maxPerStep') };
}

export function checkManagedImplementation(
  ctx: ValidateContext,
  value: unknown,
  path: string,
  known: string[],
): ManagedImplementationTemplate | false | undefined {
  if (value === false) return false;
  const raw = readMapping(ctx, value, path);
  if (!raw) return;
  readEntries(ctx, raw, path, ['v', 'mode', 'targetChecks', 'criteria', 'limits', 'escalation']);
  if (raw.v !== 1)
    addError(ctx, `${path}.v`, 'unsupported implementation template version; expected 1');
  if (raw.mode !== 'units') addError(ctx, `${path}.mode`, 'must be units');
  const escalation =
    'escalation' in raw
      ? escalationOf(ctx, raw.escalation, `${path}.escalation`, known)
      : undefined;
  return {
    v: 1,
    mode: 'units',
    targetChecks: list(ctx, raw.targetChecks, `${path}.targetChecks`, 80),
    criteria: list(ctx, raw.criteria, `${path}.criteria`, 1000),
    limits: limitsOf(ctx, raw.limits, `${path}.limits`),
    ...(escalation ? { escalation } : {}),
  };
}
