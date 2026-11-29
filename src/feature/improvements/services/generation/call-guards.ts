import { createHash } from 'node:crypto';
import { isAppError } from '../../../../platform/errors/index.ts';
import type { GenerationCallInput, GenerationCallRecord } from '../../types/generation-call.ts';
import { canonical } from '../../types/canonical.ts';

export function failure(error: unknown, aborted: boolean, cancelled: boolean) {
  const unsent =
    isAppError(error) &&
    ['improvements.generation_input', 'improvements.budget_unbounded'].includes(error.code);
  const output = isAppError(error) && error.code === 'improvements.generation_output_invalid';
  const status: GenerationCallRecord['status'] = unsent || output ? 'failed' : 'unknown';
  const code = unsent
    ? error.code
    : output
      ? error.code
      : aborted
        ? cancelled
          ? 'improvements.generation_aborted'
          : 'improvements.generation_timeout'
        : isAppError(error) && error.code === 'improvements.generation_model_unavailable'
          ? error.code
          : 'improvements.generation_unknown';
  const usage =
    output && typeof error.cause === 'object' && error.cause !== null
      ? (error.cause as { cost: number | null; tokens: number | null })
      : null;
  return { unsent, status, code, usage };
}

export function generationFingerprint(input: GenerationCallInput): string {
  return canonical({
    ...input,
    baseSnapshot: createHash('sha256').update(input.baseSnapshot).digest('hex'),
  });
}

export function resumable(record: GenerationCallRecord): boolean {
  return (
    record.status === 'refused' &&
    [
      'improvements.generation_paused',
      'improvements.generation_aborted',
      'improvements.generation_stale',
      'improvements.generation_guard_failed',
    ].includes(record.reason?.code ?? '')
  );
}

export function sameRefusedInput(
  record: GenerationCallRecord,
  input: GenerationCallInput,
): boolean {
  if (record.status !== 'refused') return false;
  const {
    policyRevision: _revision,
    selection: _selection,
    ...scope
  } = JSON.parse(generationFingerprint(input)) as GenerationCallInput;
  const {
    policyRevision: _oldRevision,
    selection: _oldSelection,
    ...oldScope
  } = JSON.parse(record.fingerprint) as GenerationCallInput;
  return canonical(scope) === canonical(oldScope);
}
