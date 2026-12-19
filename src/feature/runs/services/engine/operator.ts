import { createHash } from 'node:crypto';
import { rejected } from '../../../../platform/errors/index.ts';
import { operatorControls } from '../../machine/operator.ts';
import type { Event } from '../../machine/index.ts';
import { findGroup, type RunState } from '../../types/index.ts';
import {
  operatorConflict,
  type OperatorAcknowledgment,
  type OperatorCommand,
  type OperatorCommit,
} from '../../types/operator/command.ts';
import { CHECK_RERUN_REASON_LIMIT } from '../../types/verification/admission.ts';
import type { RunEngine } from '../engine.ts';
import type { RunStates } from '../states.ts';

export interface OperatorAuthority {
  /** Stable principal, derived from the authenticated actor, never from request params. */
  subject: string;
  authorize(): void;
}

export interface OperatorAdmission {
  state: RunState;
  authorize(): void;
  record(receiptId?: string): OperatorCommit;
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** Called while holding engine.serial; authorization precedes registry, state and ledger reads. */
export function admitOperator(
  states: RunStates,
  request: OperatorCommand,
  authority: OperatorAuthority,
  now: number,
): { replay: OperatorAcknowledgment } | OperatorAdmission {
  authority.authorize();
  const {
    runId,
    group,
    step,
    key,
    action,
    expectedRevision,
    previousReceipt,
    reason,
    parentRevision,
  } = request;
  const state = states.get(runId);
  if (action === 'rerun') {
    if (
      !previousReceipt ||
      !reason?.trim() ||
      reason.length > CHECK_RERUN_REASON_LIMIT ||
      parentRevision !== undefined
    )
      throw rejected('check rerun requires a previous receipt and a bounded diagnostic reason');
  } else if (action === 'strategy') {
    if (
      !parentRevision ||
      !reason?.trim() ||
      reason.length > CHECK_RERUN_REASON_LIMIT ||
      previousReceipt !== undefined
    )
      throw rejected('strategy requires a parent revision and a bounded reason');
  } else if (
    previousReceipt !== undefined ||
    reason !== undefined ||
    parentRevision !== undefined
  ) {
    throw rejected('unexpected operator command parameters');
  }
  const fingerprint = digest([
    runId,
    group,
    step,
    action,
    expectedRevision,
    previousReceipt ?? null,
    reason ?? null,
    parentRevision ?? null,
  ]);
  const prior = states.operatorReplay(runId, authority.subject, key);
  if (prior) {
    if (prior.fingerprint !== fingerprint)
      throw operatorConflict(
        'operator.key_conflict',
        'operator key was already used for a different request',
      );
    return { replay: prior.acknowledgment };
  }
  const { revision, actions } = operatorControls(state, group, step, now);
  if (expectedRevision !== revision)
    throw operatorConflict('operator.stale', 'operator revision is stale; reread the step');
  if (!actions.includes(action)) throw rejected(`${action} is not available for this step`);
  return {
    state,
    authorize: authority.authorize,
    record: (receiptId) => ({
      subject: authority.subject,
      key,
      fingerprint,
      expectedRevision,
      acknowledgment: { runId, group, step, action, revision, ...(receiptId ? { receiptId } : {}) },
    }),
  };
}

function operatorEvent(state: RunState, request: OperatorCommand): Event {
  switch (request.action) {
    case 'pause':
      return { kind: 'hold', hold: 'paused', operator: true };
    case 'continue':
      return state.run.hold === 'paused'
        ? { kind: 'hold', hold: null }
        : {
            kind: 'retry',
            group: request.group,
            continueImplementation: true,
            attemptSeq: findGroup(state, request.group)!.attempts.at(-1)!.seq,
          };
    case 'cancel':
      return { kind: 'cancel', group: request.group };
    case 'strategy':
      return {
        kind: 'operator_strategy',
        group: request.group,
        step: request.step,
        parentRevision: request.parentRevision!,
        reason: request.reason!,
      };
    case 'rerun':
      throw rejected('rerun requires managed check admission');
  }
}

export interface OperatorEngineCommit {
  record: OperatorCommit;
  /** Recheck after async preflight, immediately before transition and save. */
  authorize(): void;
}

export function runOperatorControl(
  engine: RunEngine,
  request: OperatorCommand,
  authority: OperatorAuthority,
) {
  return engine.serial(async () => {
    const admission = engine.admitOperator(request, authority);
    if ('replay' in admission) return admission.replay;
    const record = admission.record();
    await engine.apply(admission.state, operatorEvent(admission.state, request), {
      record,
      authorize: admission.authorize,
    });
    return record.acknowledgment;
  });
}

export function needsRuntimeCheck(state: RunState, event: Event) {
  const { unitPlan, singleUnit } = state.run;
  return (
    event.kind === 'operator_strategy' ||
    (event.kind === 'variant_set' && (unitPlan || singleUnit)) ||
    (unitPlan && event.kind === 'report' && event.report.verdict === 'done' && !event.report.plan)
  );
}
