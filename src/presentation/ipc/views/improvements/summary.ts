/** Count chains once per reached stage, never repeated experiment pairs. */
export function improvementSummary(
  states: { stage?: string; kinds?: string[]; outcomes?: string[] }[],
) {
  const count = (kind: 'problem' | 'hypothesis' | 'experiment') =>
    states.filter((state) => state.kinds?.includes(kind)).length;
  return {
    problems: count('problem'),
    hypotheses: count('hypothesis'),
    experiments: count('experiment'),
    awaitingDecision: states.filter((state) => state.stage === 'awaiting_decision').length,
    accepted: states.filter((state) => state.outcomes?.includes('accepted')).length,
    rejected: states.filter((state) => state.outcomes?.includes('rejected')).length,
  };
}
