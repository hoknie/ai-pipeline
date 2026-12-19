import { rejected } from '../../../../../platform/errors/index.ts';
import { eligibleReruns, operatorCheckAttempt } from '../../../machine/operator.ts';
import { findGroup, type RunState } from '../../../types/index.ts';
import type { OperatorAcknowledgment, OperatorCommand } from '../../../types/operator/command.ts';
import type { VerificationExecutionAdmission } from '../../../ports/verification/execution.ts';
import type { OperatorAuthority } from '../../engine/operator.ts';
import type { RunChecksDependencies } from '../observations/context.ts';
import { reserveCheck, type CheckAdmission, type CheckContext } from '../check-start.ts';

/** Resolve the check from an exact terminal receipt; no synthetic worker token. */
function operatorCheckContext(state: RunState, request: OperatorCommand) {
  const group = findGroup(state, request.group);
  const previous =
    group &&
    eligibleReruns(state, group, request.step).find(
      (receipt) => receipt.id === request.previousReceipt,
    );
  const attempt = group?.attempts.at(-1);
  if (!group || !previous || !attempt)
    throw rejected('check rerun requires a current terminal receipt in this step');
  return { state, group, attempt, previous };
}

type OperatorCheckResult = { acknowledgment: OperatorAcknowledgment } & (
  CheckAdmission | { created?: never }
);

export async function operatorRerun(
  deps: RunChecksDependencies,
  request: OperatorCommand,
  authority: OperatorAuthority,
  prepare: (
    context: CheckContext,
    checkId: string,
    reserve: (
      admission: VerificationExecutionAdmission,
      checkPreparation: () => void,
    ) => Promise<OperatorCheckResult>,
    resolve: () => CheckContext,
  ) => Promise<OperatorCheckResult>,
): Promise<OperatorAcknowledgment> {
  const { engine, states } = deps;
  const resolveForAdmission = () => {
    const admitted = engine.admitOperator(request, authority);
    if ('replay' in admitted) return admitted;
    return { admitted, context: operatorCheckContext(admitted.state, request) };
  };
  const initial = await engine.serial(async () => resolveForAdmission());
  if ('replay' in initial) return initial.replay;
  const checkId = initial.context.previous.checkId;
  const reserved = await prepare(
    initial.context,
    checkId,
    async (admission, checkPreparation) => {
      const current = resolveForAdmission();
      if ('replay' in current) return { acknowledgment: current.replay };
      let acknowledgment: OperatorAcknowledgment | undefined;
      const result = await reserveCheck(deps, current.context, checkId, admission, {
        rerun: { previousId: current.context.previous.id, reason: request.reason! },
        checkPreparation,
        operatorCommit: (id) => {
          const record = current.admitted.record(id);
          acknowledgment = record.acknowledgment;
          return { record, authorize: authority.authorize };
        },
      });
      return { ...result, acknowledgment: acknowledgment! };
    },
    () => {
      authority.authorize();
      const state = states.get(request.runId);
      const group = findGroup(state, request.group);
      const attempt = group && operatorCheckAttempt(state, group, request.step);
      if (!group || !attempt) throw rejected('operator check authorization was revoked');
      return { state, group, attempt };
    },
  );
  return reserved.acknowledgment;
}
