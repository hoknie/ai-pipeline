import type { TerminalFact } from '../../feature/improvements/types/index.ts';
import type { ImprovementHistoryPort } from '../../feature/improvements/ports/index.ts';
import { isRunFinished, isServiceGroup, type RunState } from '../../feature/runs/types/index.ts';

function ordinaryTerminal(state: RunState): boolean {
  const { run } = state;
  return (
    run.finishedAt !== null &&
    isRunFinished(state) &&
    run.origin === 'ordinary' &&
    run.probeOf === null
  );
}

/** Only typed persisted outcomes are evidence; prose never supplies a classification. */
export function terminalFacts(state: RunState): TerminalFact[] {
  const { run } = state;
  if (!ordinaryTerminal(state)) return [];
  const facts: TerminalFact[] = [];
  for (const group of state.groups) {
    // Be defensive about snapshots constructed before service groups were split out.
    if (isServiceGroup(group)) continue;
    const source = `runs/${run.id}/groups/${group.slug}`;
    const common = {
      rootId: run.id,
      repository: run.repository,
      pipeline: run.pipeline,
      origin: 'ordinary' as const,
    };
    for (const attempt of group.attempts) {
      if (
        attempt.status !== 'finished' ||
        attempt.finishedAt === null ||
        attempt.reason !== null ||
        attempt.report?.verdict !== 'rejected' ||
        attempt.report.handoff === 'committing' ||
        !attempt.report.rejection
      )
        continue;
      const outcome = attempt.report.rejection;
      const ref = `${source}/attempts/${attempt.seq}`;
      facts.push({
        ...common,
        id: `${ref}/rejected`,
        step: attempt.stepId,
        reason: outcome.reason,
        at: outcome.at,
        evidenceRef: ref,
      });
      if (outcome.attemptLimit) {
        facts.push({
          ...common,
          id: `${ref}/attempts-exhausted`,
          step: attempt.stepId,
          reason: 'attempt_limit',
          at: outcome.at,
          evidenceRef: ref,
        });
      }
    }
    for (const [index, event] of (group.delivery.history ?? []).entries()) {
      const ref = `${source}/delivery/history/${index + 1}`;
      facts.push({
        ...common,
        id: `${ref}/conflict`,
        step: 'delivery',
        reason: 'apply_conflict',
        at: event.at,
        evidenceRef: ref,
      });
    }
  }
  return facts;
}

interface RunsHistory {
  states: {
    page(
      limit: number,
      before?: string,
      repository?: string,
    ): { runs: RunState[]; next: string | null };
  };
}

/** No completion journal exists: always rescan, including old tasks delivered only recently. */
export function createHistoryPort(runs: RunsHistory): ImprovementHistoryPort {
  return {
    async read(scope: { repository: string; pipeline: string; since: number; until: number }) {
      const facts: TerminalFact[] = [];
      let before: string | undefined;
      do {
        const page = runs.states.page(100, before, scope.repository);
        for (const state of page.runs) {
          if (state.run.repository !== scope.repository || state.run.pipeline !== scope.pipeline)
            continue;
          for (const fact of terminalFacts(state)) {
            if (fact.at > scope.since && fact.at <= scope.until) facts.push(fact);
          }
        }
        before = page.next ?? undefined;
      } while (before !== undefined);
      return facts;
    },
  };
}
