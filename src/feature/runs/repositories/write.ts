import type { Database } from '../../../platform/sqlite/index.ts';
import { json } from '../../../platform/sqlite/index.ts';
import { type Attempt, type Group, type RunState, allGroups } from '../types/index.ts';
import { writeVerificationReceipts } from './verification/receipts.ts';

function writeRunRow(database: Database, { run }: RunState): void {
  database
    .prepare(
      `INSERT INTO runs (id, repository, pipeline, base_commit, branch, ref_style, created_at, finished_at, config_json, dirty_warning, next_merge_seq, pending_delivery_json, title, name, naming_usage_json, from_queue, tags_json, queue_item, skipped_steps_json, number, hold, repair_json, variant, attachments_json, provider, author_id, created_by_system, remote_branch_json, pinned_skills_json, cleaned_at, harness, probe_of, delivery_branch_json, source_commit, source_branch, origin, verification_policy_json, continuation_envelope_json, single_unit_json, implementation_continuation_json, unit_plan_json, progress_observations_json, implementation_progress_json, unit_escalation_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET cleaned_at = excluded.cleaned_at, finished_at = excluded.finished_at, next_merge_seq = excluded.next_merge_seq, pending_delivery_json = excluded.pending_delivery_json, remote_branch_json = excluded.remote_branch_json, pinned_skills_json = excluded.pinned_skills_json, title = excluded.title, name = excluded.name, naming_usage_json = excluded.naming_usage_json, tags_json = excluded.tags_json, skipped_steps_json = excluded.skipped_steps_json, hold = excluded.hold, repair_json = excluded.repair_json, variant = excluded.variant, provider = excluded.provider, config_json = excluded.config_json`,
    )
    .run(
      run.id,
      run.repository,
      run.pipeline,
      run.baseCommit,
      run.branch,
      run.refStyle,
      run.createdAt,
      run.finishedAt,
      JSON.stringify(run.config),
      run.dirtyWarning ? 1 : 0,
      run.nextMergeSeq,
      json(run.pendingDelivery),
      run.title,
      run.name,
      json(run.namingUsage),
      run.fromQueue ? 1 : 0,
      JSON.stringify(run.tags),
      run.queueItem,
      JSON.stringify(run.skippedSteps),
      run.number,
      run.hold,
      JSON.stringify(run.repair),
      run.variant,
      JSON.stringify(run.attachments),
      run.provider,
      run.author,
      run.createdBySystem ? 1 : 0,
      json(run.remoteBranch),
      json(run.pinnedSkills ?? null),
      run.cleanedAt,
      run.harness,
      run.probeOf,
      json(run.deliveryBranch ?? null),
      run.sourceCommit ?? null,
      run.sourceBranch ?? null,
      run.origin ?? null,
      json(run.verificationPolicy ?? null),
      json(run.continuationEnvelope ?? null),
      json(run.singleUnit ?? null),
      json(run.implementationContinuation ?? null),
      json(run.unitPlan ?? null),
      json(run.progressObservations ?? null),
      json(run.implementationProgress ?? null),
      json(run.unitEscalation ?? null),
    );
}

function writeGroup(database: Database, runId: string, group: Group): void {
  database
    .prepare(
      `INSERT OR REPLACE INTO groups (run_id, slug, position, title, task, status, pending_json, rejections_json, question, reason, warnings_json, decisions_json, conflict_files_json, merge_seq, merge_in_flight, update_on_conflict, merge_commit, delivery_json, questions_json, human_only, single_unit_json, unit_plan_json, managed_terminal_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      runId,
      group.slug,
      group.position,
      group.title,
      group.task,
      group.status,
      json(group.pending),
      JSON.stringify(group.rejections),
      group.question,
      group.reason,
      JSON.stringify(group.warnings),
      JSON.stringify(group.decisions),
      JSON.stringify(group.conflictFiles),
      group.mergeSeq,
      group.mergeInFlight ? 1 : 0,
      group.updateOnConflict ? 1 : 0,
      group.mergeCommit,
      JSON.stringify(group.delivery),
      json(group.questions),
      group.humanOnly,
      json(group.singleUnit ?? null),
      json(group.unitPlan ?? null),
      group.managedTerminalAt ?? null,
    );
}

function writeAttempt(
  database: Database,
  runId: string,
  groupSlug: string,
  attempt: Attempt,
): void {
  database
    .prepare(
      `INSERT OR REPLACE INTO attempts (run_id, group_slug, seq, step_id, step_index, round, specialist, runtime, model, status, input_json, resume_session, session_id, report_json, reason_json, started_at, finished_at, usage_json, proposal_json, denials_json, outside_changes_json, chain_index, provider, requested_provider, generation, variant, reasoning_effort)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      runId,
      groupSlug,
      attempt.seq,
      attempt.stepId,
      attempt.stepIndex,
      attempt.round,
      attempt.specialist,
      attempt.runtime,
      attempt.model,
      attempt.status,
      JSON.stringify({
        input: {
          ...attempt.input,
          ...(attempt.input.continuationEnvelope
            ? {
                continuationEnvelope: {
                  version: 1,
                  provenance: attempt.input.continuationEnvelope.provenance,
                  records: [],
                },
              }
            : {}),
        },
        unspawnedPending: attempt.unspawnedPending,
        observations: attempt.observations,
        progressDecision: attempt.progressDecision,
      }),
      attempt.resumeSession,
      attempt.sessionId,
      json(attempt.report),
      json(attempt.reason),
      attempt.startedAt,
      attempt.finishedAt,
      json(attempt.usage),
      json(attempt.proposal),
      JSON.stringify(attempt.denials),
      JSON.stringify({
        paths: attempt.outsideChanges,
        unknown: attempt.outsideChangesUnknown ?? false,
      }),
      attempt.chainIndex ?? null,
      attempt.provider ?? null,
      attempt.requestedProvider ?? null,
      attempt.generation,
      attempt.variant ?? null,
      attempt.reasoningEffort ?? null,
    );
}

/** Writes the run, its groups and attempts; opens no transaction. */
export function writeRunRows(database: Database, state: RunState): void {
  writeRunRow(database, state);
  for (const group of allGroups(state)) {
    writeGroup(database, state.run.id, group);
    for (const attempt of group.attempts) writeAttempt(database, state.run.id, group.slug, attempt);
  }
  writeVerificationReceipts(database, state.verificationReceipts ?? []);
}
