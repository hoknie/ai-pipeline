import type { Database, Row } from '../../../platform/sqlite/index.ts';
import type {
  AgentBudgetRequest,
  AgentBudgetReservation,
  AgentBudgetUsage,
  BudgetStage,
} from '../types/agent-budget.ts';

function reservation(row: Row): AgentBudgetReservation {
  return {
    id: String(row.id),
    stage: row.stage as BudgetStage,
    attempt: Number(row.attempt),
    repository: String(row.repository),
    fingerprint: String(row.fingerprint),
    admittedAt: Number(row.admitted_at),
    timeoutMs: Number(row.timeout_ms),
    reserved: Number(row.reserved),
    reservedTokens: row.reserved_tokens === null ? null : Number(row.reserved_tokens),
    finishedAt: row.finished_at === null ? null : Number(row.finished_at),
    measured: row.measured === null ? null : Number(row.measured),
    measuredTokens: row.measured_tokens === null ? null : Number(row.measured_tokens),
  };
}

export class AgentBudgetRepository {
  private readonly database: Database;
  constructor(database: Database) {
    this.database = database;
  }

  get(id: string, stage: BudgetStage, attempt: number): AgentBudgetReservation | null {
    const row = this.database
      .prepare('SELECT * FROM improvement_agent_budgets WHERE id = ? AND stage = ? AND attempt = ?')
      .get(id, stage, attempt) as Row | undefined;
    return row ? reservation(row) : null;
  }

  reservations(repository: string, id: string): AgentBudgetReservation[] {
    const rows = this.database
      .prepare(
        `SELECT * FROM improvement_agent_budgets
      WHERE repository = ? AND (id = ? OR id IN (
        SELECT id FROM improvement_generation_intents WHERE improvement_id = ?
      )) ORDER BY stage, attempt`,
      )
      .all(repository, id, id) as Row[];
    return rows.map(reservation);
  }

  attempts(id: string, stage: BudgetStage): number {
    return Number(
      (
        this.database
          .prepare('SELECT COUNT(*) AS n FROM improvement_agent_budgets WHERE id = ? AND stage = ?')
          .get(id, stage) as Row
      ).n,
    );
  }

  usage(stage: BudgetStage, now: number, repository: string | null = null): AgentBudgetUsage {
    // An unfinished call holds its slot and full reserve even after its window expired.
    const row = this.database
      .prepare(
        `SELECT
      COALESCE(SUM(COALESCE(measured, reserved)), 0) AS charged,
      COALESCE(SUM(COALESCE(measured_tokens, reserved_tokens)), 0) AS charged_tokens,
      COALESCE(SUM(measured_tokens IS NULL), 0) AS unknown_tokens,
      COALESCE(SUM(reserved_tokens IS NULL AND measured_tokens IS NULL), 0) AS unbounded_tokens,
      COALESCE(SUM(finished_at IS NULL), 0) AS active,
      COALESCE(SUM(measured IS NULL), 0) AS unknown
      FROM improvement_agent_budgets WHERE stage = ? AND
      (admitted_at > ? OR finished_at IS NULL) AND (? IS NULL OR repository = ?)`,
      )
      .get(stage, now - 86_400_000, repository, repository) as Row;
    return {
      charged: Number(row.charged),
      active: Number(row.active),
      unknown: Number(row.unknown),
      chargedTokens: Number(row.charged_tokens),
      unknownTokens: Number(row.unknown_tokens),
      unboundedTokens: Number(row.unbounded_tokens),
    };
  }

  writeReserve(request: AgentBudgetRequest): void {
    this.database
      .prepare(
        `INSERT INTO improvement_agent_budgets
      (id, stage, attempt, repository, fingerprint, admitted_at, timeout_ms, reserved, reserved_tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        request.id,
        request.stage,
        request.attempt,
        request.repository,
        request.fingerprint,
        request.now,
        request.timeoutMs,
        request.upperBound,
        request.upperBoundTokens,
      );
  }

  writeFinish(
    id: string,
    stage: BudgetStage,
    attempt: number,
    now: number,
    measured: number | null,
    measuredTokens: number | null,
  ): void {
    this.database
      .prepare(
        `UPDATE improvement_agent_budgets SET finished_at = ?, measured = ?, measured_tokens = ?
      WHERE id = ? AND stage = ? AND attempt = ?`,
      )
      .run(now, measured, measuredTokens, id, stage, attempt);
  }
}
