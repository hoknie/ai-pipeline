import type { IpcContext } from '../types.ts';
import { observationsView } from '../../views/observations/attempt.ts';
import type { ParamsOf } from '../../contract/index.ts';
import { accessDenied, guard } from '../access/guard.ts';
import { actorOf } from '../../../../feature/identity/types/index.ts';
import { findGroup, supersededVerificationReceipt } from '../../../../feature/runs/types/index.ts';
import { permittedActions } from './operator-access.ts';

function subjectOf({ actor }: IpcContext): string {
  return actor.kind === 'user' ? `user:${actor.user.id}` : actor.kind;
}

function currentContext(context: IpcContext): IpcContext {
  if (context.actor.kind !== 'user') return context;
  const user = context.services.identity.users.byId(context.actor.user.id);
  if (!user || user.disabled) throw accessDenied('active user required', null);
  return { ...context, actor: actorOf(user) };
}

/** The outer run.read guard runs first; each log additionally uses its original read authority. */
export async function readObservations(params: ParamsOf<'run_observations'>, context: IpcContext) {
  const { services } = context;
  const state = services.runs.states.get(params.runId);
  const view = observationsView(state, params.group, params.attempt, params.step);
  if (params.step !== undefined) {
    const group = findGroup(state, params.group)!;
    const step = services.runs.verification.operatorStep(
      state,
      group,
      params.step,
      view.attempt,
      params.attempt !== undefined,
    );
    if (step) {
      const scope = { ...params, step: params.step };
      const [checks, liveDiff] = await Promise.all([
        services.runs.verification.operatorChecks(state, group, scope, subjectOf(context)),
        services.runs.verification.operatorLiveDiff(state, group, scope),
      ]);
      const trusted = currentContext(context);
      guard({ method: 'run_observations', params }, trusted);
      const current = services.runs.states.get(params.runId);
      const unchanged = current === state && (state.revision ?? 0) === step.revision;
      const actions = unchanged ? permittedActions(trusted, params.runId, step.actions) : [];
      const receipts = current.verificationReceipts ?? [];
      const byId = unchanged ? undefined : new Map(receipts.map((r) => [r.id, r]));
      view.managed = {
        ...step,
        checks: checks.map((check) => {
          const receipt = byId?.get(check.id);
          return {
            ...check,
            freshness: unchanged
              ? check.freshness
              : receipt && supersededVerificationReceipt(receipt, receipts)
                ? 'stale'
                : 'unknown',
            rerunnable: actions.includes('rerun') && check.rerunnable,
          };
        }),
        ...(liveDiff ? { liveDiff } : {}),
        actions,
      };
    }
    return view;
  }
  await Promise.all(
    view.references.map(async (reference) => {
      if (reference.log !== 'unknown') return;
      const index = Number(reference.ref.slice('receipt:'.length));
      const r = state.verificationReceipts?.[index];
      if (!r || r.runId !== params.runId || r.groupId !== params.group) return;
      try {
        const metadata = await services.verificationLogs.metadata(
          subjectOf(context),
          {
            runId: r.runId,
            groupId: r.groupId,
            stepId: r.stepId,
            unitId: r.unitId,
            attemptSeq: r.attemptSeq,
            generation: r.generation,
            invocationId: r.provenance.invocationId,
          },
          r.logRef,
        );
        if (metadata.losses.includes('integrity-unavailable')) {
          reference.log = 'unavailable';
        } else {
          reference.log = 'available';
          reference.logRef = r.logRef;
        }
      } catch {
        // Not found and denied are deliberately indistinguishable; no path/error text escapes.
        reference.log = 'unavailable';
      }
    }),
  );
  guard({ method: 'run_observations', params }, currentContext(context));
  return view;
}

export async function readCheckOutput(params: ParamsOf<'run_check_output'>, context: IpcContext) {
  const page = await context.services.runs.verification.operatorOutput(subjectOf(context), params);
  guard({ method: 'run_check_output', params }, currentContext(context));
  return page;
}
