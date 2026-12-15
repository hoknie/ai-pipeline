import { randomUUID } from 'node:crypto';
import { rejected } from '../../../../../platform/errors/index.ts';
import {
  assertUnitScope,
  findGroup,
  type RunState,
  type Group,
  type Attempt,
  type UnitScope,
} from '../../../types/index.ts';
import { finalUnitContext } from '../../../types/unit-plan/final.ts';
import type { RunEngine } from '../../engine.ts';
import type { WorkerCheckRequest, WorkerCheckResult } from '../../../types/verification/worker.ts';
import {
  sameVerificationScope,
  type VerificationReceiptV1,
  type VerificationScope,
} from '../../../types/verification/receipt.ts';
import type { CheckRerun } from '../../../types/verification/admission.ts';
import type {
  VerificationExecutionAdmission,
  VerificationExecutionLease,
} from '../../../ports/verification/execution.ts';
import { activeCheckWorker } from '../worker-context.ts';

export interface VerificationCheckJob {
  receipt: VerificationReceiptV1;
  admission: VerificationExecutionAdmission;
  controller: AbortController;
  promise: Promise<unknown>;
  lease?: VerificationExecutionLease;
  cleaned: boolean;
  released: boolean;
  registering: boolean;
}

/** Resolve a predecessor only after the exact current scope and input key are known. */
export function finalCheckRerun(
  state: RunState,
  scope: VerificationScope,
  key: string,
): CheckRerun | undefined {
  const previous = state.verificationReceipts
    ?.filter((r) => sameVerificationScope(r, scope) && r.managed?.key === key)
    .at(-1);
  return previous?.completion && previous.status !== 'passed'
    ? { previousId: previous.id, reason: 'Explicit final gate retry on accepted inputs' }
    : undefined;
}

export function checksAreActive(
  runId: string,
  group: string,
  pending: ReadonlyMap<string, number>,
  admissions: ReadonlyMap<VerificationExecutionAdmission, { runId: string; group: string }>,
  jobs: ReadonlyMap<string, VerificationCheckJob>,
): boolean {
  return (
    pending.has(`${runId}/${group}`) ||
    [...admissions.values()].some((scope) => scope.runId === runId && scope.group === group) ||
    [...jobs.values()].some((job) => job.receipt.runId === runId && job.receipt.groupId === group)
  );
}

export function checkStillAuthorized(state: RunState, receipt: VerificationReceiptV1): boolean {
  const group = findGroup(state, receipt.groupId);
  const attempt = group?.attempts.at(-1);
  return Boolean(
    group?.status === 'running' &&
    attempt &&
    (attempt.status === 'running' || finalUnitContext(state, group, attempt)) &&
    attempt.seq === receipt.attemptSeq &&
    attempt.generation === receipt.generation,
  );
}

export function resolveCheckContext(
  dependencies: {
    states: Parameters<typeof activeCheckWorker>[0];
    effects: Parameters<typeof activeCheckWorker>[1];
  },
  trusted: Map<string, ReturnType<typeof activeCheckWorker>>,
  token: string,
  scope?: UnitScope,
) {
  const final = trusted.get(token);
  if (final) return finalCheckContext(final.state, final.group.slug, final.attempt.seq);
  const current = activeCheckWorker(dependencies.states, dependencies.effects, token);
  assertUnitScope(current.state, current.group, current.attempt, scope);
  return current;
}

export function finalCheckContext(state: RunState, slug: string, seq: number) {
  const group = findGroup(state, slug);
  const attempt = group?.attempts.at(-1);
  if (!group || !attempt || attempt.seq !== seq || !finalUnitContext(state, group, attempt))
    throw rejected('unitPlan final verification fence is stale');
  return { state, group, attempt };
}

/** Reuses the supervised check executor; no agent, worker bearer or git handoff is created. */
export async function runUnitFinal(
  context: { state: RunState; group: Group; attempt: Attempt },
  engine: RunEngine,
  now: () => number,
  trusted: Map<string, typeof context>,
  request: (request: WorkerCheckRequest) => Promise<WorkerCheckResult>,
  wait: (id: string) => Promise<unknown>,
  beforeStart?: () => Promise<void>,
): Promise<void> {
  const { state, group, attempt } = context;
  const token = randomUUID();
  trusted.set(token, context);
  const started = now();
  const finalAttempt = group.unitPlan!.final!.attempt;
  const receiptIds: string[] = [];
  let problem: string | undefined;
  try {
    await beforeStart?.();
    for (const checkId of group.unitPlan!.revision.finalCheckIds) {
      finalCheckContext(state, group.slug, attempt.seq);
      const final = group.unitPlan!.final!;
      if (now() - final.startedAt >= final.reservedMs)
        throw rejected('unitPlan final reserved budget exhausted');
      const result = await request({
        token,
        checkId,
      });
      receiptIds.push(result.receiptId);
      await wait(result.receiptId);
    }
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error);
  } finally {
    trusted.delete(token);
  }
  await engine.serial(() =>
    engine.apply(state, {
      kind: 'unit_final_finished',
      finalAttempt,
      group: group.slug,
      seq: attempt.seq,
      receiptIds,
      elapsedMs: Math.max(0, now() - started),
      ...(problem ? { problem } : {}),
    }),
  );
}
