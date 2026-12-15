import type { Attempt, Group, Report } from '../../types/index.ts';
import { askFromReport } from '../review/handoff.ts';
import { restorePending } from '../steps.ts';

/** A specialist reported on its pipeline action. */
export function finishAction(group: Group, attempt: Attempt, report: Report): void {
  if (report.verdict === 'done') {
    group.status = 'merged';
    group.pending = null;
    group.reason = null;
    return;
  }
  if (report.verdict === 'rejected') {
    const detail = (report.feedback ?? report.summary).trim();
    restorePending(group);
    group.status = 'failed';
    group.reason = `reported rejected${detail ? `: ${detail.split('\n')[0]}` : ''}`;
    return;
  }
  askFromReport(group, attempt, report);
}
