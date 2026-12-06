import type { VerificationPolicyV1 } from '../../../types/pipeline.ts';
import {
  addError,
  readEntries,
  readMapping,
  readString,
  type ValidateContext,
} from '../../validate-context.ts';

export function checkVerificationPolicy(
  ctx: ValidateContext,
  value: unknown,
  path: string,
  required: string[],
): VerificationPolicyV1 | undefined {
  const raw = readMapping(ctx, value, path);
  if (!raw) return;
  readEntries(ctx, raw, path, ['v', 'revision', 'checks']);
  if (raw.v !== 1)
    addError(ctx, `${path}.v`, 'unsupported verification policy version; expected 1');
  const revision = readString(ctx, raw.revision, `${path}.revision`);
  const checks: VerificationPolicyV1['checks'] = [];
  if (!Array.isArray(raw.checks) || raw.checks.length > 50)
    addError(ctx, `${path}.checks`, 'must be a catalog of at most 50 checks');
  else
    raw.checks.forEach((value, index) => {
      const field = `${path}.checks[${index}]`;
      const row = readMapping(ctx, value, field);
      if (!row) return;
      readEntries(ctx, row, field, ['id', 'command', 'scope', 'source', 'revision', 'argv', 'cwd']);
      const strings = Object.fromEntries(
        ['id', 'command', 'source', 'revision', 'cwd'].map((key) => [
          key,
          readString(ctx, row[key], `${field}.${key}`),
        ]),
      );
      if (row.scope !== 'final' && row.scope !== 'target')
        addError(ctx, `${field}.scope`, 'check scope must be target or final');
      const argv: string[] = [];
      if (!Array.isArray(row.argv) || row.argv.length === 0 || row.argv.length > 100)
        addError(ctx, `${field}.argv`, 'must be a non-empty bounded argv array');
      else
        row.argv.forEach((arg, i) => {
          if (typeof arg !== 'string' || arg.length > 2000)
            addError(ctx, `${field}.argv[${i}]`, 'must be a bounded string');
          else argv.push(arg);
        });
      if (Object.values(strings).some((item) => item === null)) return;
      const { id, command, source, revision, cwd } = strings as Record<string, string>;
      if (id !== id!.trim())
        addError(ctx, `${field}.id`, 'must not have leading or trailing whitespace');
      if (id!.length > 80) addError(ctx, `${field}.id`, 'must be at most 80 characters');
      if (checks.some((check) => check.id === id))
        addError(ctx, `${field}.id`, 'duplicate check ID');
      if (checks.some((check) => check.command === command))
        addError(ctx, `${field}.command`, 'ambiguous required check mapping');
      checks.push({
        id: id!,
        command: command!,
        source: source!,
        revision: revision!,
        cwd: cwd!,
        argv,
        scope: row.scope === 'target' ? 'target' : 'final',
      });
    });
  for (const command of required) {
    if (checks.filter((check) => check.command === command && check.scope === 'final').length !== 1)
      addError(
        ctx,
        `${path}.checks`,
        `required check must map to exactly one final check ID: ${command}`,
      );
  }
  return { v: 1, revision: revision ?? '', checks };
}
