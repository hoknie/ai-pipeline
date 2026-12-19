import type { SQLInputValue } from 'node:sqlite';

import {
  withConfigDefaults,
  type ResolvedConfig,
  type Runtime,
  type ReasoningEffort,
} from '../../swarm-config/types/index.ts';
import type { HumanDecision } from '../../agents/types/index.ts';
import type { Database, Row } from '../../../platform/sqlite/index.ts';
import { nullable, parse, text } from '../../../platform/sqlite/index.ts';
import { readVerificationReceipts } from './verification/receipts.ts';
import { readOperatorRevision } from './operator.ts';
import {
  type Attempt,
  type AttemptStatus,
  type Group,
  type GroupStatus,
  type RefStyle,
  type RunState,
  readImplementationProgress,
  readFrozenUnitEscalation,
  MESSAGE_GROUP,
  RUN_HOLDS,
  REPAIR_GROUP,
  RESOLVE_GROUP,
  emptyRepair,
  SPLIT_GROUP,
  DEFAULT_HARNESS,
  isActionGroup,
  isHarness,
  pendingDelivery,
} from '../types/index.ts';

export function hydrateRun(database: Database, row: Row): RunState {
  const runId = String(row.id);
  const attemptRows = database
    .prepare('SELECT * FROM attempts WHERE run_id = ? ORDER BY group_slug, seq')
    .all(runId) as Row[];
  const groupRows = database
    .prepare('SELECT * FROM groups WHERE run_id = ? ORDER BY position')
    .all(runId) as Row[];
  const groups = groupRows.map((group) => hydrateGroup(group, attemptRows));
  const verificationReceipts = readVerificationReceipts(database, runId);
  const policy = nullable<unknown>(row.implementation_progress_json ?? null);
  const operator = readOperatorRevision(database, runId);
  return {
    revision: Number(operator?.revision ?? 0),
    ...(row.hold === 'paused' && operator?.operator_paused === 1 ? { operatorPaused: true } : {}),
    run: {
      id: runId,
      origin: ['ordinary', 'research', 'probe', 'experiment'].includes(String(row.origin))
        ? (row.origin as NonNullable<RunState['run']['origin']>)
        : 'unknown',
      repository: String(row.repository),
      pipeline: String(row.pipeline),
      variant: row.variant === null || row.variant === undefined ? 'default' : String(row.variant),
      provider: text(row.provider ?? null),
      author: text(row.author_id ?? null),
      createdBySystem: Number(row.created_by_system ?? 0) === 1,
      baseCommit: String(row.base_commit),
      branch: String(row.branch),
      refStyle: String(row.ref_style) as RefStyle,
      createdAt: Number(row.created_at),
      finishedAt: row.finished_at === null ? null : Number(row.finished_at),
      config: withConfigDefaults(parse<ResolvedConfig>(row.config_json ?? null)),
      verificationPolicy: nullable(row.verification_policy_json ?? null),
      continuationEnvelope: nullable(row.continuation_envelope_json ?? null),
      singleUnit: nullable(row.single_unit_json ?? null),
      unitPlan: nullable(row.unit_plan_json ?? null),
      implementationContinuation: nullable(row.implementation_continuation_json ?? null),
      progressObservations: nullable(row.progress_observations_json ?? null),
      implementationProgress: policy === null ? null : readImplementationProgress(policy),
      unitEscalation: readFrozenUnitEscalation(nullable(row.unit_escalation_json ?? null)),
      deliveryBranch: nullable(row.delivery_branch_json ?? null),
      sourceCommit: text(row.source_commit ?? null),
      sourceBranch: text(row.source_branch ?? null),
      dirtyWarning: Number(row.dirty_warning) === 1,
      nextMergeSeq: Number(row.next_merge_seq),
      pendingDelivery: nullable(row.pending_delivery_json ?? null),
      remoteBranch: nullable(row.remote_branch_json ?? null),
      cleanedAt:
        row.cleaned_at === null || row.cleaned_at === undefined ? null : Number(row.cleaned_at),
      title: row.title === null || row.title === undefined ? null : String(row.title),
      name: row.name === null || row.name === undefined ? null : String(row.name),
      namingUsage: nullable(row.naming_usage_json ?? null),
      fromQueue: Number(row.from_queue ?? 0) === 1,
      queueItem: text(row.queue_item ?? null),
      number: Number(row.number ?? 0),
      harness: isHarness(row.harness) ? row.harness : DEFAULT_HARNESS,
      probeOf: text(row.probe_of ?? null),
      hold: RUN_HOLDS.find((hold) => hold === row.hold) ?? null,
      tags: row.tags_json ? parse(row.tags_json) : [],
      skippedSteps: row.skipped_steps_json ? parse(row.skipped_steps_json) : [],
      repair: hydrateRepair(row.repair_json ?? null),
      attachments: row.attachments_json ? parse(row.attachments_json) : [],
      ...pinned(row.pinned_skills_json ?? null),
    },
    split: groups.find((group) => group.slug === SPLIT_GROUP) ?? null,
    groups: groups.filter(
      (group) =>
        ![SPLIT_GROUP, MESSAGE_GROUP, RESOLVE_GROUP, REPAIR_GROUP].includes(group.slug) &&
        !isActionGroup(group),
    ),
    message: groups.find((group) => group.slug === MESSAGE_GROUP) ?? null,
    resolve: groups.find((group) => group.slug === RESOLVE_GROUP) ?? null,
    repair: groups.find((group) => group.slug === REPAIR_GROUP) ?? null,
    actions: groups.filter(isActionGroup),
    ...(verificationReceipts.length ? { verificationReceipts } : {}),
  };
}

/** `pinnedSkills` of a row; a run from before registry skills has none. */
function pinned(value: SQLInputValue): Pick<RunState['run'], 'pinnedSkills'> {
  const found = nullable<NonNullable<RunState['run']['pinnedSkills']>>(value);
  return found === null ? {} : { pinnedSkills: found };
}

function hydrateRepair(value: SQLInputValue): RunState['run']['repair'] {
  if (typeof value !== 'string') return emptyRepair();
  try {
    return { ...emptyRepair(), ...(JSON.parse(value) as object) };
  } catch {
    return emptyRepair();
  }
}

function hydrateGroup(group: Row, attemptRows: Row[]): Group {
  return {
    ...(typeof group.managed_terminal_at === 'number'
      ? { managedTerminalAt: group.managed_terminal_at }
      : {}),
    ...(group.unit_plan_json && group.unit_plan_json !== 'null'
      ? { unitPlan: parse<NonNullable<Group['unitPlan']>>(group.unit_plan_json) }
      : {}),
    ...(group.single_unit_json && group.single_unit_json !== 'null'
      ? { singleUnit: parse<NonNullable<Group['singleUnit']>>(group.single_unit_json) }
      : {}),
    slug: String(group.slug),
    title: String(group.title),
    task: String(group.task),
    position: Number(group.position),
    status: String(group.status) as GroupStatus,
    pending: nullable(group.pending_json ?? null),
    rejections: parse(group.rejections_json ?? null),
    attempts: attemptRows
      .filter((attempt) => attempt.group_slug === group.slug)
      .map((attempt) => hydrateAttempt(attempt)),
    question: text(group.question ?? null),
    questions: nullable(group.questions_json ?? null),
    humanOnly:
      group.human_only === 'review' ||
      group.human_only === 'request' ||
      group.human_only === 'review_cycle'
        ? group.human_only
        : null,
    reason: text(group.reason ?? null),
    warnings: parse(group.warnings_json ?? null),
    decisions: parse<(Omit<HumanDecision, 'by'> & { by?: unknown })[]>(
      group.decisions_json ?? null,
    ).map(({ attemptSeq, ...decision }) => ({
      ...decision,
      ...(Number.isInteger(attemptSeq) ? { attemptSeq } : {}),
      by: decision.by === 'autopilot' ? ('autopilot' as const) : ('human' as const),
    })),
    conflictFiles: parse(group.conflict_files_json ?? null),
    mergeSeq: group.merge_seq === null ? null : Number(group.merge_seq),
    mergeInFlight: Number(group.merge_in_flight) === 1,
    updateOnConflict: Number(group.update_on_conflict) === 1,
    mergeCommit: text(group.merge_commit ?? null),
    delivery: { ...pendingDelivery(), ...(group.delivery_json ? parse(group.delivery_json) : {}) },
  };
}

function hydrateAttempt(row: Row): Attempt {
  type Envelope = Pick<Attempt, 'input' | 'unspawnedPending' | 'observations' | 'progressDecision'>;
  const storedInput = parse<Attempt['input'] | Envelope>(row.input_json ?? null);
  const envelope: Envelope = 'input' in storedInput ? storedInput : { input: storedInput };
  const outside = row.outside_changes_json
    ? parse<string[] | { paths: string[]; unknown: boolean } | null>(row.outside_changes_json)
    : null;
  return {
    seq: Number(row.seq),
    stepId: String(row.step_id),
    stepIndex: Number(row.step_index),
    round: Number(row.round),
    specialist: String(row.specialist),
    runtime: String(row.runtime) as Runtime,
    model: text(row.model ?? null),
    ...(typeof row.variant === 'string' ? { variant: row.variant } : {}),
    ...(typeof row.reasoning_effort === 'string'
      ? { reasoningEffort: row.reasoning_effort as ReasoningEffort }
      : {}),
    generation:
      row.generation === null || row.generation === undefined ? null : Number(row.generation),
    ...(row.chain_index !== null && row.chain_index !== undefined
      ? { chainIndex: Number(row.chain_index) }
      : {}),
    ...(typeof row.provider === 'string' ? { provider: row.provider } : {}),
    ...(typeof row.requested_provider === 'string'
      ? { requestedProvider: row.requested_provider }
      : {}),
    status: String(row.status) as AttemptStatus,
    input: envelope.input,
    ...(envelope.unspawnedPending ? { unspawnedPending: envelope.unspawnedPending } : {}),
    ...(envelope.observations ? { observations: envelope.observations } : {}),
    ...(envelope.progressDecision ? { progressDecision: envelope.progressDecision } : {}),
    resumeSession: text(row.resume_session ?? null),
    sessionId: text(row.session_id ?? null),
    report: nullable(row.report_json ?? null),
    reason: nullable(row.reason_json ?? null),
    startedAt: Number(row.started_at),
    finishedAt: row.finished_at === null ? null : Number(row.finished_at),
    usage: nullable(row.usage_json ?? null),
    proposal: nullable(row.proposal_json ?? null),
    denials: row.denials_json ? parse(row.denials_json) : [],
    outsideChanges: Array.isArray(outside) ? outside : (outside?.paths ?? []),
    outsideChangesUnknown:
      outside === null || (!Array.isArray(outside) && outside.unknown === true),
  };
}
