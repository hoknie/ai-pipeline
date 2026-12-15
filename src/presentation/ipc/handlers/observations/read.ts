import type { IpcContext } from '../types.ts';
import { observationsView } from '../../views/observations/attempt.ts';

/** The outer run.read guard runs first; each log additionally uses its original read authority. */
export async function readObservations(
  params: { runId: string; group: string; attempt?: number },
  context: IpcContext,
) {
  const { services, actor } = context;
  const state = services.runs.states.get(params.runId);
  const view = observationsView(state, params.group, params.attempt);
  await Promise.all(
    view.references.map(async (reference) => {
      if (reference.log !== 'unknown') return;
      const index = Number(reference.ref.slice('receipt:'.length));
      const r = state.verificationReceipts?.[index];
      if (!r || r.groupId !== params.group || r.attemptSeq !== view.attempt) return;
      try {
        const subject = actor.kind === 'user' ? `user:${actor.user.id}` : actor.kind;
        const metadata = await services.verificationLogs.metadata(
          subject,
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
  return view;
}
