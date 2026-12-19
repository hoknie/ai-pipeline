import type {
  ManagedLiveDiffView,
  ManagedStepView,
  VerificationLogPage,
} from '../../../feature/runs/types/index.ts';

function formatLiveDiff({ readAt, counts }: ManagedLiveDiffView): string {
  const summary = counts
    ? `${counts.total} distinct paths; staged ${counts.staged}, unstaged ${counts.unstaged}, untracked ${counts.untracked}.`
    : 'unknown (not a clean result).';
  return `Live worktree changes (read at ${new Date(readAt).toISOString()}): ${summary}`;
}

export function formatManagedStep(view: ManagedStepView): string[] {
  const { time, budget } = view;
  const known = (n: number | null) => n ?? 'unknown';
  return [
    `Managed ${view.step}${view.historical ? ' (historical attempt)' : ''}: ${view.phase} / ${view.status}. ${view.reason ?? ''}`,
    ...(view.finalGate ? [`Final gate: ${view.finalGate}.`] : []),
    `Revision: ${view.revision}; plan: ${view.planRevision ?? 'none'}. Actions: ${view.actions.join(', ') || 'none'}.`,
    `Time (ms): elapsed ${known(time.wallMs)}, active ${known(time.activeMs)}, queue ${known(time.queueMs)}, paused/waiting ${known(time.pausedMs)}.`,
    `Tokens: input ${known(time.inputTokens)}, output ${known(time.outputTokens)}.`,
    `Budget (not ETA): wallMs ${known(budget.wallMs)}, agentMs ${known(budget.agentMs)}, tokens ${known(budget.tokens)}.`,
    ...view.units.flatMap((unit) => [
      `${unit.id} (${unit.status}): ${unit.goal ?? 'unknown'}`,
      ...unit.criteria.map((criterion) => `  - ${criterion}`),
      ...(unit.reason ? [`  Reason: ${unit.reason}`] : []),
      ...(unit.handoff
        ? [`  Saved handoff: attempt ${unit.handoff.seq}, revision ${unit.handoff.revision}.`]
        : []),
    ]),
    ...(view.liveDiff ? [formatLiveDiff(view.liveDiff)] : []),
    ...(view.claim
      ? [
          `${view.claim.accepted ? 'Accepted handoff report' : 'Unconfirmed report'}: ${view.claim.summary}`,
        ]
      : []),
    ...view.checks.map(
      (check) =>
        `${check.checkId} [${check.scope}] ${check.outcome}, ${check.freshness}; receipt ${check.id}, attempt ${check.attempt}; log ${check.log}.`,
    ),
  ];
}

export function formatCheckPage(page: VerificationLogPage): string {
  const status = `${page.stream}: bytes ${page.offset}–${page.nextOffset}; ${page.eof ? 'EOF' : `nextOffset=${page.nextOffset}`}`;
  const losses = page.losses.length ? ` (retained output only: ${page.losses.join(', ')})` : '';
  return `${status}${losses}\n${Buffer.from(page.base64, 'base64').toString('utf8')}`;
}
