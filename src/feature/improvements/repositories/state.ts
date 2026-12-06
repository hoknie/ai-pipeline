import type { Database } from '../../../platform/sqlite/index.ts';
import { conflict } from '../../../platform/errors/index.ts';
import { stateFilter } from './state/filter.ts';
import type {
  ImprovementCommand,
  ImprovementDetail,
  ImprovementEntity,
  ImprovementHistory,
  ImprovementListQuery,
  ImprovementPage,
  ImprovementState,
  ImprovementStage,
} from '../types/index.ts';

const tables = {
  problem: 'improvement_problems',
  hypothesis: 'improvement_hypotheses',
  candidate: 'improvement_candidates',
  experiment: 'improvement_experiments',
  proposal: 'improvement_proposals',
  decision: 'improvement_decisions',
} as const;

export class ImprovementStateRepository {
  private readonly database: Database;
  constructor(database: Database) {
    this.database = database;
  }

  transaction<T>(work: () => T): T {
    return this.database.transaction(work);
  }

  find(id: string): ImprovementState | undefined {
    const row = this.database
      .prepare('SELECT state_json FROM improvements WHERE id = ?')
      .get(id) as { state_json: string } | undefined;
    return row ? (JSON.parse(row.state_json) as ImprovementState) : undefined;
  }

  event(eventId: string): { fingerprint: string; result: ImprovementState } | undefined {
    const row = this.database
      .prepare('SELECT fingerprint, result_json FROM improvement_events WHERE event_id = ?')
      .get(eventId) as { fingerprint: string; result_json: string } | undefined;
    return row
      ? { fingerprint: row.fingerprint, result: JSON.parse(row.result_json) as ImprovementState }
      : undefined;
  }

  detail(state: ImprovementState): ImprovementDetail {
    const rows = this.database
      .prepare(
        'SELECT history_json FROM improvement_events WHERE improvement_id = ? ORDER BY revision',
      )
      .all(state.id) as { history_json: string }[];
    return {
      state,
      history: rows.map((row) => JSON.parse(row.history_json) as ImprovementHistory),
    };
  }

  list(query: ImprovementListQuery): ImprovementPage {
    const { limit = 50, offset = 0 } = query;
    const { clause, values } = stateFilter(query);
    const total = (
      this.database
        .prepare(`SELECT COUNT(*) AS total FROM improvements WHERE ${clause}`)
        .get(...values) as { total: number }
    ).total;
    const rows = this.database
      .prepare(`SELECT state_json FROM improvements WHERE ${clause} ORDER BY id LIMIT ? OFFSET ?`)
      .all(...values, limit, offset) as { state_json: string }[];
    return {
      items: rows.map((row) => JSON.parse(row.state_json) as ImprovementState),
      total,
      limit,
      offset,
    };
  }

  /** Authorization projection: no candidate snapshots, diffs, events or reservations. */
  metadata(query: ImprovementListQuery): {
    id: string;
    repository: string;
    pipeline: string;
    sourceRootIds: string[];
    stage: ImprovementStage;
    kinds: string[];
    outcomes: string[];
  }[] {
    const { clause, values } = stateFilter(query);
    const rows = this.database
      .prepare(
        `
      SELECT id, repository, pipeline, stage,
        (SELECT json_group_array(DISTINCT json_extract(e.value, '$.kind'))
         FROM json_each(improvements.state_json, '$.entities') e) AS kinds_json,
        (SELECT json_group_array(DISTINCT json_extract(e.value, '$.outcome'))
         FROM json_each(improvements.state_json, '$.entities') e
         WHERE json_extract(e.value, '$.kind') = 'decision') AS outcomes_json,
        (SELECT json_group_array(DISTINCT roots.value)
         FROM json_each(improvements.state_json, '$.entities') entities,
              json_each(entities.value, '$.sourceRootIds') roots) AS roots_json
       FROM improvements WHERE ${clause} ORDER BY id
    `,
      )
      .all(...values) as {
      id: string;
      repository: string;
      pipeline: string;
      roots_json: string;
      stage: ImprovementStage;
      kinds_json: string;
      outcomes_json: string;
    }[];
    return rows.map(
      ({ id, repository, pipeline, roots_json, stage, kinds_json, outcomes_json }) => ({
        id,
        repository,
        pipeline,
        sourceRootIds: JSON.parse(roots_json) as string[],
        stage,
        kinds: JSON.parse(kinds_json) as string[],
        outcomes: JSON.parse(outcomes_json) as string[],
      }),
    );
  }

  /** Called only inside the service transaction: snapshot, immutable entity, event and intent. */
  write(command: ImprovementCommand, fingerprint: string, state: ImprovementState): void {
    if (command.expectedRevision === 0) {
      this.database
        .prepare(
          'INSERT INTO improvements (id, repository, pipeline, rev, stage, reason_code, state_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          state.id,
          state.repository,
          state.pipeline,
          state.rev,
          state.stage,
          state.reason?.code ?? null,
          JSON.stringify(state),
        );
    } else {
      const result = this.database
        .prepare(
          'UPDATE improvements SET rev = ?, stage = ?, reason_code = ?, state_json = ? WHERE id = ? AND rev = ?',
        )
        .run(
          state.rev,
          state.stage,
          state.reason?.code ?? null,
          JSON.stringify(state),
          state.id,
          command.expectedRevision,
        );
      if (result.changes !== 1)
        throw conflict('improvements.revision', 'Improvement revision conflict');
    }
    if ('entity' in command.event) this.writeEntity(command.event.entity);
    const history: ImprovementHistory = {
      eventId: command.eventId,
      revision: state.rev,
      at: state.updatedAt,
      event: command.event,
      ...(command.intent ? { intent: command.intent } : {}),
    };
    this.database
      .prepare(
        'INSERT INTO improvement_events (event_id, improvement_id, fingerprint, revision, history_json, result_json) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        command.eventId,
        state.id,
        fingerprint,
        state.rev,
        JSON.stringify(history),
        JSON.stringify(state),
      );
    if (command.intent)
      this.database
        .prepare(
          'INSERT INTO improvement_intents (id, event_id, improvement_id, intent_json) VALUES (?, ?, ?, ?)',
        )
        .run(command.intent.id, command.eventId, state.id, JSON.stringify(command.intent));
  }

  private writeEntity(entity: ImprovementEntity): void {
    const predecessor =
      'problemId' in entity
        ? entity.problemId
        : 'hypothesisId' in entity
          ? entity.hypothesisId
          : 'candidateId' in entity
            ? entity.candidateId
            : 'experimentId' in entity
              ? entity.experimentId
              : 'proposalId' in entity
                ? entity.proposalId
                : undefined;
    if (predecessor === undefined) {
      this.database
        .prepare(
          `INSERT INTO ${tables[entity.kind]} (id, improvement_id, entity_json) VALUES (?, ?, ?)`,
        )
        .run(entity.id, entity.improvementId, JSON.stringify(entity));
    } else {
      this.database
        .prepare(
          `INSERT INTO ${tables[entity.kind]} (id, improvement_id, predecessor_id, entity_json) VALUES (?, ?, ?, ?)`,
        )
        .run(entity.id, entity.improvementId, predecessor, JSON.stringify(entity));
    }
  }
}
