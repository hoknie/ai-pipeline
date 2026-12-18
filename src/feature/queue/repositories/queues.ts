import { DELIVERY_MODES } from '../../swarm-config/types/index.ts';
import { ON_LIMIT_MODES, readImplementationProgress } from '../../runs/types/index.ts';
import type { Database, Row } from '../../../platform/sqlite/index.ts';
import { json, nullable, parse, text } from '../../../platform/sqlite/index.ts';
import { QUEUE_SCOPES } from '../../swarm-config/types/index.ts';
import {
  emptyGlobalQueue,
  type GlobalQueue,
  type Queue,
  type QueueFilter,
  type QueueItem,
} from '../types/index.ts';
import { TaskLinksRepository } from './links.ts';

export class QueueRepository {
  private readonly database: Database;
  private readonly links: TaskLinksRepository;

  constructor(database: Database, links: TaskLinksRepository) {
    this.database = database;
    this.links = links;
  }

  loadQueue(repository: string): Queue | null {
    const row = this.database
      .prepare('SELECT * FROM queues WHERE repository = ?')
      .get(repository) as Row | undefined;
    return row ? this.hydrateQueue(row) : null;
  }

  queues(): Queue[] {
    const rows = this.database.prepare('SELECT * FROM queues ORDER BY repository').all() as Row[];
    return rows.map((row) => this.hydrateQueue(row));
  }

  /** The runs that a return item of some queue refers to. */
  queuedRunIds(): string[] {
    const rows = this.database
      .prepare('SELECT DISTINCT run_id FROM queue_items WHERE run_id IS NOT NULL')
      .all() as Row[];
    return rows.map((row) => String(row.run_id));
  }

  /** The largest task number among the queue items of the repository; 0 when none. */
  maxItemNumber(repository: string): number {
    const row = this.database
      .prepare('SELECT COALESCE(MAX(number), 0) AS max FROM queue_items WHERE repository = ?')
      .get(repository) as { max: number };
    return Number(row.max);
  }

  /** One statement, no transaction of its own: the scenario of removing a tag opens it. */
  dropItemTag(repository: string, id: string): void {
    this.database
      .prepare(
        `UPDATE queue_items SET tags_json = (SELECT json_group_array(value) FROM json_each(tags_json) WHERE value <> ?)
         WHERE repository = ? AND EXISTS (SELECT 1 FROM json_each(tags_json) WHERE value = ?)`,
      )
      .run(id, repository, id);
  }

  /** One statement, no transaction of its own: the scenario of removing a tag opens it. */
  dropFilterTag(repository: string, id: string): void {
    this.database
      .prepare(
        `UPDATE queues SET filter_json = json_set(filter_json, '$.tags', json((SELECT json_group_array(value) FROM json_each(filter_json, '$.tags') WHERE value <> ?)))
         WHERE repository = ? AND EXISTS (SELECT 1 FROM json_each(filter_json, '$.tags') WHERE value = ?)`,
      )
      .run(id, repository, id);
  }

  /** No transaction of its own: the queue of a project that moved gets its new path. */
  moveQueue(from: string, to: string): void {
    this.database.exec('PRAGMA defer_foreign_keys = ON');
    this.database
      .prepare('UPDATE queue_items SET repository = ? WHERE repository = ?')
      .run(to, from);
    this.database.prepare('UPDATE queues SET repository = ? WHERE repository = ?').run(to, from);
  }

  saveQueue(queue: Queue): void {
    this.database.transaction(() => this.saveQueueStored(queue));
  }

  /** The queue and its items; no transaction of its own: a scenario that writes several opens it. */
  saveQueueStored(queue: Queue): void {
    {
      this.database
        .prepare(
          `INSERT INTO queues (repository, status, parallel, runs_json, acknowledged_json, stop_json, updated_at, autopilot, skip_failed, skipped_json, autopilot_answer, on_limit, next_number, priority_json, auto_answer, filter_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (repository) DO UPDATE SET status = excluded.status, parallel = excluded.parallel, runs_json = excluded.runs_json, acknowledged_json = excluded.acknowledged_json, stop_json = excluded.stop_json, updated_at = excluded.updated_at, autopilot = excluded.autopilot, skip_failed = excluded.skip_failed, skipped_json = excluded.skipped_json, autopilot_answer = excluded.autopilot_answer, on_limit = excluded.on_limit, next_number = excluded.next_number, priority_json = excluded.priority_json, auto_answer = excluded.auto_answer, filter_json = excluded.filter_json`,
        )
        .run(
          queue.repository,
          queue.status,
          queue.parallel,
          JSON.stringify(queue.runs),
          JSON.stringify(queue.acknowledged),
          json(queue.stop),
          queue.updatedAt,
          queue.autopilot ? 1 : 0,
          queue.skipFailed ? 1 : 0,
          JSON.stringify(queue.skipped),
          queue.autopilotAnswer,
          queue.onLimit,
          queue.nextNumber,
          JSON.stringify(queue.priority),
          queue.autoAnswer ? 1 : 0,
          JSON.stringify(queue.filter),
        );
      this.database.prepare('DELETE FROM queue_items WHERE repository = ?').run(queue.repository);
      const insert = this.database.prepare(
        `INSERT INTO queue_items (id, repository, position, pipeline, task, groups_json, title, error, created_at, auto_deliver, tags_json, inherit_tags, skip_json, delivery_mode, run_id, postponed, number, variant, global_position, provider, author_id, created_by_system, delivery_branch_json, single_unit_json, implementation_continuation_json, unit_plan_json, progress_observations_json, implementation_progress_json, unit_escalation_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      queue.items.forEach((item, position) => {
        this.links.replaceSource(
          item.id,
          ['blocked_by'],
          item.after.map((target) => ({ kind: 'blocked_by' as const, target })),
          queue.updatedAt,
        );
        insert.run(
          item.id,
          queue.repository,
          position,
          item.pipeline,
          item.task,
          json(item.groups),
          item.title,
          item.error,
          item.createdAt,
          item.autoDeliver === null ? null : item.autoDeliver ? 1 : 0,
          JSON.stringify(item.tags),
          item.inheritTags ? 1 : 0,
          JSON.stringify(item.skip),
          item.deliveryMode,
          item.run,
          item.postponed ? 1 : 0,
          item.number,
          item.variant,
          item.globalPosition ?? null,
          item.provider,
          item.author,
          item.createdBySystem ? 1 : 0,
          json(item.deliveryBranch ?? null),
          json(item.singleUnit ?? null),
          json(item.implementationContinuation ?? null),
          json(item.unitPlan ?? null),
          json(item.progressObservations ?? null),
          json(item.implementationProgress ?? null),
          json(item.unitEscalation ?? null),
        );
      });
    }
  }

  /** The global queue: its row always exists after the migration. */
  loadGlobal(now: number): GlobalQueue {
    const row = this.database.prepare('SELECT * FROM global_queue WHERE id = 1').get() as
      Row | undefined;
    if (!row) return emptyGlobalQueue(now);
    const filter = hydrateGlobalFilter(row.filter_json);
    return {
      status: String(row.status) === 'running' ? 'running' : 'stopped',
      parallel: Number(row.parallel),
      autopilot: Number(row.autopilot ?? 0) === 1,
      autoAnswer: Number(row.auto_answer ?? 0) === 1,
      skipFailed: Number(row.skip_failed ?? 0) === 1,
      autopilotAnswer: text(row.autopilot_answer ?? null),
      onLimit: ON_LIMIT_MODES.find((mode) => mode === row.on_limit) ?? 'wait',
      filter,
      runs: parse(row.runs_json ?? null),
      priority: parse(row.priority_json ?? null),
      acknowledged: parse(row.acknowledged_json ?? null),
      skipped: parse(row.skipped_json ?? null),
      stop: nullable(row.stop_json ?? null),
      appliedScope: QUEUE_SCOPES.find((scope) => scope === row.applied_scope) ?? 'project',
      updatedAt: Number(row.updated_at),
    };
  }

  saveGlobal(queue: GlobalQueue): void {
    this.database
      .prepare(
        `UPDATE global_queue SET status = ?, parallel = ?, autopilot = ?, auto_answer = ?, skip_failed = ?, autopilot_answer = ?, on_limit = ?, filter_json = ?, runs_json = ?, priority_json = ?, acknowledged_json = ?, skipped_json = ?, stop_json = ?, applied_scope = ?, updated_at = ?
         WHERE id = 1`,
      )
      .run(
        queue.status,
        queue.parallel,
        queue.autopilot ? 1 : 0,
        queue.autoAnswer ? 1 : 0,
        queue.skipFailed ? 1 : 0,
        queue.autopilotAnswer,
        queue.onLimit,
        JSON.stringify(queue.filter),
        JSON.stringify(queue.runs),
        JSON.stringify(queue.priority),
        JSON.stringify(queue.acknowledged),
        JSON.stringify(queue.skipped),
        json(queue.stop),
        queue.appliedScope,
        queue.updatedAt,
      );
  }

  private hydrateQueue(row: Row): Queue {
    const repository = String(row.repository);
    const items = this.database
      .prepare('SELECT * FROM queue_items WHERE repository = ? ORDER BY position')
      .all(repository) as Row[];
    const blocked = this.links.blockedBy(repository);
    return {
      repository,
      status: String(row.status) as Queue['status'],
      parallel: Number(row.parallel),
      autopilot: Number(row.autopilot ?? 0) === 1,
      autoAnswer: Number(row.auto_answer ?? 0) === 1,
      skipFailed: Number(row.skip_failed ?? 0) === 1,
      skipped: row.skipped_json ? parse(row.skipped_json) : [],
      autopilotAnswer: text(row.autopilot_answer ?? null),
      onLimit: ON_LIMIT_MODES.find((mode) => mode === row.on_limit) ?? 'wait',
      nextNumber: Number(row.next_number ?? 1),
      priority: row.priority_json ? parse(row.priority_json) : [],
      filter: hydrateFilter(row.filter_json),
      items: items.map((item) => hydrateItem(item, blocked.get(String(item.id)) ?? [])),
      runs: parse(row.runs_json ?? null),
      acknowledged: parse(row.acknowledged_json ?? null),
      stop: nullable(row.stop_json ?? null),
      updatedAt: Number(row.updated_at),
    };
  }
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function filterFields(value: unknown): Record<string, unknown> {
  try {
    const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : null;
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function hydrateFilter(value: unknown): QueueFilter {
  const filter = filterFields(value);
  return { pipelines: strings(filter.pipelines), tags: strings(filter.tags) };
}

function hydrateGlobalFilter(value: unknown): GlobalQueue['filter'] {
  const filter = filterFields(value);
  return {
    pipelines: strings(filter.pipelines),
    projects: strings(filter.projects),
    tags: strings(filter.tags),
  };
}

function hydrateItem(item: Row, after: string[]): QueueItem {
  const escalation = nullable<NonNullable<QueueItem['unitEscalation']>>(
    item.unit_escalation_json ?? null,
  );
  const policy = nullable<unknown>(item.implementation_progress_json ?? null);
  const observations = nullable<NonNullable<QueueItem['progressObservations']>>(
    item.progress_observations_json ?? null,
  );
  return {
    ...(policy === null ? {} : { implementationProgress: readImplementationProgress(policy) }),
    ...(escalation === null ? {} : { unitEscalation: escalation }),
    id: String(item.id),
    number: Number(item.number),
    pipeline: String(item.pipeline),
    variant: item.variant === null || item.variant === undefined ? 'default' : String(item.variant),
    provider: text(item.provider ?? null),
    author: text(item.author_id ?? null),
    createdBySystem: Number(item.created_by_system ?? 0) === 1,
    task: text(item.task ?? null),
    groups: nullable(item.groups_json ?? null),
    ...(observations ? { progressObservations: observations } : {}),
    ...(item.unit_plan_json && item.unit_plan_json !== 'null'
      ? { unitPlan: parse<NonNullable<QueueItem['unitPlan']>>(item.unit_plan_json) }
      : {}),
    ...(item.implementation_continuation_json
      ? {
          implementationContinuation:
            nullable<NonNullable<QueueItem['implementationContinuation']>>(
              item.implementation_continuation_json,
            ) ?? undefined,
        }
      : {}),
    ...(item.single_unit_json
      ? {
          singleUnit:
            nullable<NonNullable<QueueItem['singleUnit']>>(item.single_unit_json) ?? undefined,
        }
      : {}),
    title: text(item.title ?? null),
    autoDeliver:
      item.auto_deliver === null || item.auto_deliver === undefined
        ? null
        : Number(item.auto_deliver) === 1,
    deliveryMode: DELIVERY_MODES.find((mode) => mode === item.delivery_mode) ?? null,
    deliveryBranch: nullable(item.delivery_branch_json ?? null),
    tags: item.tags_json ? parse(item.tags_json) : [],
    inheritTags: Number(item.inherit_tags ?? 1) === 1,
    skip: item.skip_json ? parse(item.skip_json) : [],
    after,
    postponed: Number(item.postponed ?? 0) === 1,
    createdAt: Number(item.created_at),
    error: text(item.error ?? null),
    run: text(item.run_id ?? null),
    ...(item.global_position === null || item.global_position === undefined
      ? {}
      : { globalPosition: Number(item.global_position) }),
  };
}
