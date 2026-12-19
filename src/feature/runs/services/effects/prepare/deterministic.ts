import { runGit } from '../../../../../platform/git/index.ts';
import type { Prepared } from '../context.ts';

/** Only the two pinned trees. No hooks, external diff, worktree code or raw source in the handoff. */
export async function inspectRevision(root: string, base: string, head: string) {
  const valid = (s: string) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s);
  if (!valid(base) || !valid(head)) return 'Revision checks unavailable: invalid revision';
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames'];
  const options = { timeoutMs: 5000 };
  try {
    const range = [base, head, '--'];
    const [names, check] = await Promise.all([
      runGit(root, [...diff, '--name-only', '-z', ...range], options),
      runGit(root, [...diff, '--check', ...range], { ...options, allowFailure: true }),
    ]);
    const files = names.stdout.split('\0').filter(Boolean);
    const tests = files.filter((f) =>
      /(^|\/)(__tests__|tests?|specs?)\/|\.(test|spec)\.|_test\.|(^|\/)test_/.test(f),
    );
    const issues = check.stdout.split('\n').flatMap((line) => {
      const m = /^(.+):(\d+): (.+)$/.exec(line);
      return m
        ? [
            {
              path: m[1]!.slice(0, 140),
              line: Number(m[2]),
              kind: m[3]!.includes('conflict marker') ? 'conflict marker' : 'diff check',
            },
          ]
        : [];
    });
    return JSON.stringify({
      base,
      head,
      changed: files.length,
      testPaths: tests.length,
      diffCheck:
        check.code === 0 ? 'clean' : check.code === 2 && issues.length ? 'issues' : 'unavailable',
      issues: issues.slice(0, 4),
      omitted: Math.max(0, issues.length - 4),
    });
  } catch {
    return 'Revision checks unavailable: Git could not compare the pinned trees';
  }
}

export async function loadRevisionChecks(p: Prepared) {
  const { attempt, state, group, worktree } = p;
  if (state.run.probeOf || !state.groups.includes(group)) return;
  const review = attempt.input.review;
  if (review && (review.role !== 'review' || review.audit?.stage === 'design')) return;
  const source = review?.revision?.implementationSeq;
  const prior = group.attempts.findLast(
    (a) =>
      a.seq < attempt.seq &&
      a.status === 'finished' &&
      a.report?.verdict === 'done' &&
      (source === undefined || a.seq === source),
  );
  if (!prior) return;
  const base = review?.diff?.base ?? state.run.baseCommit;
  const head =
    prior.report?.reviewHead ??
    (
      await runGit(worktree, ['rev-parse', 'HEAD'], { timeoutMs: 3000 }).catch(() => null)
    )?.stdout.trim();
  const result = head
    ? await inspectRevision(worktree, base, head)
    : 'Revision checks unavailable: missing HEAD';
  p.revisionChecks = [result, p.revisionChecks].filter(Boolean).join('\n');
}
