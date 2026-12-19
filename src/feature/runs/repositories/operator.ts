import { parse, type Database } from '../../../platform/sqlite/index.ts';
import type { OperatorAcknowledgment, OperatorCommit } from '../types/operator/command.ts';

export function readOperatorRevision(database: Database, runId: string) {
  return database
    .prepare('SELECT revision, operator_paused FROM operator_revisions WHERE run_id = ?')
    .get(runId);
}

export function writeOperatorRevision(database: Database, runId: string, paused: boolean): number {
  const row = database
    .prepare(
      `INSERT INTO operator_revisions (run_id, revision, operator_paused) VALUES (?, 1, ?)
       ON CONFLICT(run_id) DO UPDATE SET revision = revision + 1,
         operator_paused = excluded.operator_paused RETURNING revision`,
    )
    .get(runId, Number(paused)) as { revision: number };
  return row.revision;
}

export function readOperatorReplay(
  database: Database,
  runId: string,
  subject: string,
  key: string,
) {
  const row = database
    .prepare(
      'SELECT fingerprint, acknowledgment_json FROM operator_commands WHERE run_id = ? AND subject = ? AND command_key = ?',
    )
    .get(runId, subject, key);
  return row
    ? {
        fingerprint: String(row.fingerprint),
        acknowledgment: parse<OperatorAcknowledgment>(row.acknowledgment_json ?? null),
      }
    : undefined;
}

/** Part of the enclosing run transaction. */
export function writeOperatorAcknowledgment(
  database: Database,
  runId: string,
  command: OperatorCommit,
  revision: number,
): void {
  database
    .prepare(
      `INSERT INTO operator_commands (run_id, subject, command_key, fingerprint, acknowledgment_json)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      runId,
      command.subject,
      command.key,
      command.fingerprint,
      JSON.stringify({ ...command.acknowledgment, revision }),
    );
}
