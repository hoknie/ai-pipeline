import { type Database, type Row, text, parse } from '../../../platform/sqlite/index.ts';
import {
  type RunState,
  parseActionSlug,
  MESSAGE_GROUP,
  REPAIR_GROUP,
  RESOLVE_GROUP,
  SPLIT_GROUP,
  runTitle,
} from '../types/index.ts';

import { hydrateRun } from './rows.ts';
import { writeRunRows } from './write.ts';
import {
  readOperatorRevision,
  writeOperatorAcknowledgment,
  writeOperatorRevision,
} from './operator.ts';
import { operatorConflict, type OperatorCommit } from '../types/operator/command.ts';

export class RunRepository {
  private readonly database: Database;

  constructor(database: Database) {
    this.database = database;
  }

  /** Writes the run with its groups and attempts in one transaction. */
  saveRun(state: RunState, command?: OperatorCommit): void {
    const revision = this.database.transaction(() => {
      if (command) {
        const current = readOperatorRevision(this.database, state.run.id)?.revision;
        if (Number(current ?? 0) !== command.expectedRevision)
          throw operatorConflict('operator.stale', 'operator revision is stale; reread the step');
      }
      const revision = this.writeRun(state);
      if (command) writeOperatorAcknowledgment(this.database, state.run.id, command, revision);
      return revision;
    });
    state.revision = revision;
    if (command) command.acknowledgment.revision = revision;
  }

  /** The same write without a transaction of its own, for a scenario that opened one. */
  writeRun(state: RunState): number {
    writeRunRows(this.database, state);
    return writeOperatorRevision(
      this.database,
      state.run.id,
      state.run.hold === 'paused' && !!state.operatorPaused,
    );
  }

  loadRun(id: string): RunState | null {
    const row = this.database.prepare('SELECT * FROM runs WHERE id = ?').get(id) as Row | undefined;
    return row ? hydrateRun(this.database, row) : null;
  }

  /** Reference and access fields only: no config, attempts or hydrated run state. */
  metadata(id: string) {
    const row = this.database
      .prepare(
        'SELECT id, repository, author_id, pipeline, tags_json, number, title FROM runs WHERE id = ?',
      )
      .get(id) as Row | undefined;
    if (!row) return null;
    const groups = row.title
      ? []
      : (this.database
          .prepare('SELECT slug, title, task FROM groups WHERE run_id = ? ORDER BY position')
          .all(id) as { slug: string; title: string; task: string }[]);
    return {
      id: String(row.id),
      repository: String(row.repository),
      author: text(row.author_id ?? null),
      pipeline: String(row.pipeline),
      tags: row.tags_json ? parse<string[]>(row.tags_json) : [],
      number: Number(row.number ?? 0),
      title: runTitle({
        run: { title: text(row.title ?? null) },
        split: groups.find((group) => group.slug === SPLIT_GROUP) ?? null,
        groups: groups.filter(
          ({ slug }) =>
            ![SPLIT_GROUP, MESSAGE_GROUP, RESOLVE_GROUP, REPAIR_GROUP].includes(slug) &&
            parseActionSlug(slug) === null,
        ),
      }),
    };
  }

  /** The run that started from queue item `item` in the repository, if any. */
  /** The run created from a queue item; `repository` null looks in every repository: item ids are unique on the machine. */
  runOfQueueItem(repository: string | null, item: string): RunState | null {
    const row = (
      repository === null
        ? this.database.prepare('SELECT * FROM runs WHERE queue_item = ? LIMIT 1').get(item)
        : this.database
            .prepare('SELECT * FROM runs WHERE repository = ? AND queue_item = ? LIMIT 1')
            .get(repository, item)
    ) as Row | undefined;
    return row ? hydrateRun(this.database, row) : null;
  }

  activeRuns(): RunState[] {
    const rows = this.database
      .prepare('SELECT * FROM runs WHERE finished_at IS NULL ORDER BY created_at, id')
      .all() as Row[];
    return rows.map((row) => hydrateRun(this.database, row));
  }

  /** Finished runs whose delivery had not finished. */
  deliveringRuns(): RunState[] {
    const rows = this.database
      .prepare(
        'SELECT * FROM runs WHERE finished_at IS NOT NULL AND pending_delivery_json IS NOT NULL ORDER BY created_at, id',
      )
      .all() as Row[];
    return rows.map((row) => hydrateRun(this.database, row));
  }

  /** Ids of the runs with an attempt that ran out of a usage limit. */
  limitedRunIds(): string[] {
    const rows = this.database
      .prepare(
        `SELECT DISTINCT run_id FROM attempts WHERE reason_json LIKE '%"usage_limit"%' ORDER BY run_id`,
      )
      .all() as Row[];
    return rows.map((row) => String(row.run_id));
  }

  /** The largest task number among the runs of the repository; 0 when none. */
  maxNumber(repository: string): number {
    const row = this.database
      .prepare('SELECT COALESCE(MAX(number), 0) AS max FROM runs WHERE repository = ?')
      .get(repository) as { max: number };
    return Number(row.max);
  }

  /**
   * The id of the main run of the repository with this task number; null when there is none. A
   * probe copies the number of its base, and `#N` names the run the task was started as.
   */
  runIdByNumber(repository: string, number: number): string | null {
    const row = this.database
      .prepare(
        `SELECT id FROM runs WHERE repository = ? AND number = ?
         ORDER BY (probe_of IS NULL) DESC, created_at, id LIMIT 1`,
      )
      .get(repository, number) as { id: string } | undefined;
    return row?.id ?? null;
  }

  /** One statement, no transaction of its own: the runs of a project that moved get its new path. */
  moveRuns(from: string, to: string): void {
    this.database.prepare('UPDATE runs SET repository = ? WHERE repository = ?').run(to, from);
  }

  /**
   * One statement, no transaction of its own: takes the tag off every run of the repository,
   * finished too. The scenario of removing a tag opens the transaction.
   */
  dropTag(repository: string, id: string): void {
    this.database
      .prepare(
        `UPDATE runs SET tags_json = (SELECT json_group_array(value) FROM json_each(tags_json) WHERE value <> ?)
         WHERE repository = ? AND EXISTS (SELECT 1 FROM json_each(tags_json) WHERE value = ?)`,
      )
      .run(id, repository, id);
  }
}
