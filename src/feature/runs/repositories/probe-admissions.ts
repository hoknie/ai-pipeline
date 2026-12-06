import { conflict, invalid } from '../../../platform/errors/index.ts';
import type { ProbeAdmissionOptions } from '../types/probe/admission.ts';
import { ProbeBudgetError } from '../types/probe/admission/error.ts';
import type { Database, Row } from '../../../platform/sqlite/index.ts';
import { admissionProblem, inWindow } from '../types/index.ts';
import type { ProbeLimits } from '../types/index.ts';

/** What one reservation takes: an id of the request, the key of the task, the places and the moment. */
export interface ProbeReservation extends ProbeAdmissionOptions {
  repository?: string | null;
  completed?: () => readonly string[];
  /** The id the reservation is remembered by: the experiment id, or the id of the probe run. */
  id: string;
  /** The root of the chain of probes: the task the places belong to. */
  rootRunId: string;
  /** The places the request takes: one for a single probe, the whole plan for an experiment. */
  runs: number;
  /** The moment of admission: the start of its life in the window. */
  now: number;
}

/**
 * The places of the probe budget that plans and single probes have taken. `reserve` counts the
 * task and the window and writes its row in one transaction, so of two requests for the last
 * place exactly one passes; a refusal writes nothing and names the limit. A place is never
 * returned: the window forgets it after a day, the task keeps it for good. `restore` writes the
 * reservation of a plan admitted before without a check, and a repeated write by the same id
 * changes nothing.
 */
export class ProbeAdmissionRepository {
  private readonly database: Database;
  private readonly limits: ProbeLimits;

  constructor(database: Database, limits: ProbeLimits) {
    this.database = database;
    this.limits = limits;
  }

  /** Takes the places of the task and refuses the whole request when a limit does not hold. */
  reserve(reservation: ProbeReservation): void {
    this.database.transaction(() => {
      this.validate(reservation);
      const previous = this.database
        .prepare('SELECT * FROM probe_admissions WHERE id = ?')
        .get(reservation.id) as Row | undefined;
      if (previous) {
        if (
          previous.root_run_id !== reservation.rootRunId ||
          previous.runs !== reservation.runs ||
          previous.repository !== (reservation.repository ?? null) ||
          previous.operation !== (reservation.operation ?? 'manual') ||
          previous.fingerprint !== (reservation.fingerprint ?? null)
        ) {
          throw conflict(
            'probe.admission_conflict',
            `conflicting probe admission ${reservation.id}`,
          );
        }
        if (previous.active === 0) {
          for (const id of reservation.completed?.() ?? []) this.writeComplete(id);
          this.checkConcurrency(reservation);
          this.database
            .prepare('UPDATE probe_admissions SET active = 1 WHERE id = ?')
            .run(reservation.id);
        }
        return;
      }
      // A historical run is not the effect of a new reservation, including contrast members
      // whose charge belongs to their experiment rather than to their own run id.
      if (this.database.prepare('SELECT id FROM runs WHERE id = ?').get(reservation.id)) {
        throw conflict(
          'probe.admission_conflict',
          `probe admission id belongs to an existing run ${reservation.id}`,
        );
      }
      const used = this.used(reservation.rootRunId, reservation.now);
      const problem = admissionProblem(
        used.taskRuns,
        used.windowRuns,
        reservation.runs,
        this.limits,
      );
      if (problem !== null) {
        const root = used.taskRuns + reservation.runs > this.limits.taskRunsMax;
        throw new ProbeBudgetError(problem, {
          scope: root ? 'root' : 'global_window',
          limit: root ? this.limits.taskRunsMax : this.limits.windowRunsMax,
          used: root ? used.taskRuns : used.windowRuns,
          requested: reservation.runs,
        });
      }
      this.checkCeilings(reservation, used);
      for (const id of reservation.completed?.() ?? []) this.writeComplete(id);
      this.checkConcurrency(reservation);
      this.database
        .prepare(
          'INSERT INTO probe_admissions (id, root_run_id, admitted_at, runs, repository, operation, fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          reservation.id,
          reservation.rootRunId,
          reservation.now,
          reservation.runs,
          reservation.repository ?? null,
          reservation.operation ?? 'manual',
          reservation.fingerprint ?? null,
        );
    });
  }

  /** Writes the reservation of an admitted plan again; the same id does not count twice. */
  restore(reservation: ProbeReservation): void {
    this.database
      .prepare(
        'INSERT OR IGNORE INTO probe_admissions (id, root_run_id, admitted_at, runs, repository) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        reservation.id,
        reservation.rootRunId,
        reservation.now,
        reservation.runs,
        reservation.repository ?? null,
      );
  }

  private validate(reservation: ProbeReservation): void {
    if (reservation.operation === 'automatic' && !reservation.fingerprint) {
      throw invalid('probe.admission', 'automatic probe admission requires a plan fingerprint');
    }
    if (
      !Number.isSafeInteger(reservation.runs) ||
      reservation.runs <= 0 ||
      !Number.isFinite(reservation.now)
    ) {
      throw invalid(
        'probe.admission',
        'probe admission requires a positive integer plan and finite time',
      );
    }
    for (const value of Object.values(reservation.limits ?? {})) {
      if (!Number.isSafeInteger(value) || value < 0)
        throw invalid('probe.admission', 'probe ceiling must be a nonnegative safe integer');
    }
  }

  /** Releases a known-finished slot only: its lifetime/window charge is never changed. */
  complete(id: string): void {
    this.database.transaction(() => this.writeComplete(id));
  }

  quotaUsage(now: number, repository: string | null) {
    const row = this.database
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN admitted_at > ? AND admitted_at <= ? THEN runs ELSE 0 END),0) AS runs,
      COALESCE(SUM(active),0) AS active,
      MIN(CASE WHEN admitted_at > ? AND admitted_at <= ? THEN admitted_at + ? ELSE NULL END) AS next_at
      FROM probe_admissions WHERE (? IS NULL OR repository = ? OR repository IS NULL)`,
      )
      .get(
        now - this.limits.windowMs,
        now,
        now - this.limits.windowMs,
        now,
        this.limits.windowMs,
        repository,
        repository,
      ) as Row;
    return {
      runs: Number(row.runs),
      active: Number(row.active),
      nextAt: row.next_at === null ? null : Number(row.next_at),
      windowLimit: this.limits.windowRunsMax,
    };
  }

  private writeComplete(id: string): void {
    this.database.prepare('UPDATE probe_admissions SET active = 0 WHERE id = ?').run(id);
  }

  private checkConcurrency(reservation: ProbeReservation): void {
    const limits = reservation.limits;
    if (!limits) return;
    const row = this.database
      .prepare(
        `SELECT COUNT(*) AS global_used,
      COALESCE(SUM(? IS NULL OR repository = ? OR repository IS NULL), 0) AS project_used
      FROM probe_admissions WHERE active = 1`,
      )
      .get(reservation.repository ?? null, reservation.repository ?? null) as Row;
    for (const [scope, limit, used] of [
      ['global_concurrency', limits.globalConcurrency, Number(row.global_used)],
      ['project_concurrency', limits.projectConcurrency, Number(row.project_used)],
    ] as const) {
      if (limit !== undefined && used + 1 > limit) {
        throw new ProbeBudgetError(
          `probe budget ${scope}: limit ${limit}, used ${used}, requested 1`,
          { scope, limit, used, requested: 1 },
        );
      }
    }
  }

  private checkCeilings(
    reservation: ProbeReservation,
    used: { taskRuns: number; windowRuns: number },
  ): void {
    const limits = reservation.limits;
    if (!limits) return;
    const project = this.database
      .prepare(
        `SELECT COALESCE(SUM(runs), 0) AS used FROM probe_admissions
      WHERE admitted_at > ? AND admitted_at <= ? AND (? IS NULL OR repository = ? OR repository IS NULL)`,
      )
      .get(
        reservation.now - this.limits.windowMs,
        reservation.now,
        reservation.repository ?? null,
        reservation.repository ?? null,
      ) as Row;
    const checks = [
      ['global_window', limits.globalWindowRuns, used.windowRuns],
      ['project_window', limits.projectWindowRuns, Number(project.used)],
      ['root', limits.rootRuns, used.taskRuns],
      ['plan', limits.planRuns, 0],
    ] as const;
    for (const [scope, limit, count] of checks) {
      if (limit !== undefined && count + reservation.runs > limit) {
        throw new ProbeBudgetError(
          `probe budget ${scope}: limit ${limit}, used ${count}, requested ${reservation.runs}`,
          { scope, limit, used: count, requested: reservation.runs },
        );
      }
    }
  }

  /** Every run that is a probe in the table of runs: the restore of the places its admission took. */
  probes(): { id: string; probeOf: string; createdAt: number; title: string | null }[] {
    const rows = this.database
      .prepare('SELECT id, probe_of, created_at, title FROM runs WHERE probe_of IS NOT NULL')
      .all() as Row[];
    return rows.map((row) => ({
      id: String(row.id),
      probeOf: String(row.probe_of),
      createdAt: Number(row.created_at),
      title: row.title === null || row.title === undefined ? null : String(row.title),
    }));
  }

  /**
   * The places the task has taken over its whole life and the places the window holds. The SQL
   * cuts the rows the window cannot hold any more; the rule itself is the one in `inWindow`.
   */
  private used(rootRunId: string, now: number): { taskRuns: number; windowRuns: number } {
    const task = this.database
      .prepare('SELECT COALESCE(SUM(runs), 0) AS used FROM probe_admissions WHERE root_run_id = ?')
      .get(rootRunId) as Row;
    const rows = this.database
      .prepare('SELECT admitted_at AS admittedAt, runs FROM probe_admissions WHERE admitted_at > ?')
      .all(now - this.limits.windowMs) as Row[];
    const windowRuns = rows.reduce(
      (total, row) =>
        inWindow(Number(row.admittedAt), now, this.limits.windowMs)
          ? total + Number(row.runs)
          : total,
      0,
    );
    return { taskRuns: Number(task.used), windowRuns };
  }
}
