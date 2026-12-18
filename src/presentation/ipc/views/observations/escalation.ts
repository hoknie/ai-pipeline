import type { Attempt, Group, ObservationsView } from '../../../../feature/runs/types/index.ts';

export function escalationSource(group: Group, selected: Attempt) {
  const marker = selected.input.review?.progressRecovery;
  if (selected.progressDecision?.escalation) return selected;
  if (!marker) return;
  return group.attempts.find(
    (a) =>
      a.seq === marker.sourceSeq &&
      a.progressDecision?.id === marker.decisionId &&
      a.progressDecision.escalation,
  );
}

/** Link the initiating decision to its own charged admission, never to the group's latest model. */
export function escalationView(group: Group, source: Attempt): ObservationsView['escalation'] {
  const decision = source?.progressDecision;
  const request = decision?.escalation;
  if (!decision || !request) return;
  const target = group.attempts.find((a) => {
    const ref = a.input.review?.progressRecovery;
    return ref?.sourceSeq === source.seq && ref.decisionId === decision.id;
  });
  const admission =
    target &&
    group.singleUnit?.admissions.find(
      (a) => a.attemptSeq === target.seq && a.admissionId === request.admissionId,
    );
  const actual = target?.observations?.launchedAssignment;
  const charged = request.admissionId !== undefined;
  const noSpawn = !charged || (admission && !admission.spawned && admission.exited);
  return {
    reason: decision.budget?.reason ?? decision.reason,
    requestedModel: request.requestedModel,
    requestedProvider: request.requestedProvider,
    actualModel: actual?.model ?? null,
    actualProvider: actual?.provider ?? null,
    budgetDelta: {
      attempts: charged ? 1 : 0,
      tokens: noSpawn ? 0 : admission?.tokenUsageKnown ? (admission.finalTokens ?? null) : null,
      timeMs: noSpawn ? 0 : admission?.runtimeExited ? admission.elapsedMs : null,
    },
  };
}
