import { createHash } from 'node:crypto';
import { rejected } from '../../../platform/errors/index.ts';
import type { ImprovementRepositoryMoveRepository } from '../repositories/repository-move.ts';
import { canonical } from '../types/canonical.ts';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

function movedScope(value: string, from: string, to: string): string {
  try {
    const scope: unknown = JSON.parse(value);
    if (Array.isArray(scope) && scope[0] === from) {
      scope[0] = to;
      return canonical(scope);
    }
  } catch {
    // Other records may carry opaque scopes, not generation suppression tuples.
  }
  return value;
}

function movedPattern(key: string, from: string, to: string): string | undefined {
  try {
    const parts: unknown = JSON.parse(key);
    if (!Array.isArray(parts) || parts[1] !== from) return undefined;
    parts[1] = to;
    return canonical(parts);
  } catch {
    return undefined;
  }
}

/** Moves scope, not identity: claim and improvement ids must not trigger another external call. */
export class ImprovementRepositoryMoveService {
  private readonly repository: ImprovementRepositoryMoveRepository;
  constructor(repository: ImprovementRepositoryMoveRepository) {
    this.repository = repository;
  }

  /** No nested transaction: compose owns the atomic move of all project data. */
  writeMove(from: string, to: string): void {
    if (this.repository.hasActiveDecisions(from))
      throw rejected('the project has active improvement decisions; roll back or reset them first');
    // Admission can await policy and sending can await a paid response. Both retain
    // the original fingerprint for CAS; do not change it until they have settled.
    for (const fingerprint of this.repository.pendingAnalysisFingerprints()) {
      const input = JSON.parse(fingerprint) as { repository?: string };
      if (input.repository === from)
        throw rejected('the project has an unfinished improvement analysis');
    }
    const records = this.repository.records();
    const keys = new Map<string, string>();
    for (const record of records) {
      const key = record.values.pattern_key;
      if (key === undefined) continue;
      const next = movedPattern(key, from, to);
      if (next !== undefined) keys.set(key, next);
    }
    const patterns = new Map(
      [...keys].flatMap(([old, next]) => [
        [old, next],
        [digest(old), digest(next)],
      ]),
    );
    const rewrite = (value: unknown, field = ''): unknown => {
      if (Array.isArray(value)) return value.map((item) => rewrite(item));
      if (value !== null && typeof value === 'object')
        return Object.fromEntries(
          Object.entries(value).map(([key, item]) => [key, rewrite(item, key)]),
        );
      if (typeof value !== 'string') return value;
      if (field === 'repository' && value === from) return to;
      if (field === 'scope') return movedScope(value, from, to);
      if (field === 'patternKey' || field === 'patternId' || field === 'pattern_key')
        return patterns.get(value) ?? value;
      if (
        field === 'stream' &&
        value.startsWith(`reconcile:${from}:`) &&
        !value.slice(`reconcile:${from}:`.length).includes(':')
      )
        return `reconcile:${to}:${value.slice(`reconcile:${from}:`.length)}`;
      if (field === 'fingerprint') return rewriteJson(value, true);
      return value;
    };
    const rewriteJson = (value: string, fingerprint = false): string => {
      try {
        const parsed: unknown = JSON.parse(value);
        if (
          fingerprint &&
          Array.isArray(parsed) &&
          parsed[0] === 'policy-budget/v1' &&
          parsed[1] === from
        ) {
          parsed[1] = to;
          // Only the caller fingerprint is nested JSON; the other slots are
          // positional scope, revision and bounds, not arbitrary repository strings.
          if (typeof parsed[6] === 'string') parsed[6] = rewriteJson(parsed[6], true);
          return JSON.stringify(parsed);
        }
        const next =
          fingerprint && Array.isArray(parsed)
            ? parsed.map((item) =>
                typeof item === 'string' ? rewriteJson(item, true) : rewrite(item),
              )
            : rewrite(parsed);
        return canonical(next) === canonical(parsed) ? value : canonical(next);
      } catch {
        // Some budget clients use opaque fingerprints, which are stable identities.
        return value;
      }
    };
    for (const record of records) {
      const values = Object.fromEntries(
        Object.entries(record.values).map(([column, value]) => [
          column,
          column.endsWith('_json') ? rewriteJson(value) : String(rewrite(value, column)),
        ]),
      );
      if (Object.entries(values).some(([column, value]) => value !== record.values[column]))
        this.repository.writeRecord(record, values);
    }
  }
}
