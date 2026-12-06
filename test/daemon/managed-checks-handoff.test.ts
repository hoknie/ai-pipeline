import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, observeGit } from '../../src/platform/git/runner.ts';
import type {
  WorkerCheckResult,
  WorkerCheckStatus,
} from '../../src/feature/runs/types/verification/worker.ts';
import { executionFixture } from './managed-checks-execution.ts';
import {
  heldImplementation,
  inputOptions,
  managedConfig,
  value,
  worker,
  type Worker,
} from './managed-checks-helpers.ts';
import { until } from './harness.ts';
import { groupRef } from '../../src/feature/runs/types/index.ts';

describe('managed final check commit handoff', () => {
  it.each(['running', 'failed'] as const)(
    'does not submit a superseded passing receipt while its rerun is %s',
    async (status) => {
      const fixture = await executionFixture();
      const { h } = fixture;
      let client: Worker | undefined;
      try {
        const { state, attempt, token } = await heldImplementation(h);
        client = await worker(h, token);
        const first = value<WorkerCheckResult>(await client.call('request', { checkId: 'gate' }));
        await fixture.finish(0, 0);
        await until(
          'first check passed',
          () => state.verificationReceipts?.[0]?.status === 'passed',
        );
        await client.call('request', {
          checkId: 'gate',
          rerun: {
            previousId: first.receiptId,
            reason: 'Confirm intermittent result',
          },
        });
        await until('rerun started', () => fixture.starts === 2);
        if (status === 'failed') {
          await fixture.finish(1, 1);
          await until('rerun failed', () => state.verificationReceipts?.[1]?.status === 'failed');
        }
        await expect(
          h.call('report', {
            token,
            verdict: 'done',
            summary: 'Old success cannot hide rerun',
            feedback: null,
            questions: null,
            implementation: {
              files: [],
              resolutions: [],
              checks: [{ receiptId: first.receiptId }],
            },
          }),
        ).rejects.toThrow(status === 'running' ? /superseded|unknown|protection/ : /superseded/);
        expect(attempt.report).toBeNull();
        expect(state.verificationReceipts![0]!.status).toBe('passed');
      } finally {
        await client?.close();
        await h.close();
      }
    },
    30_000,
  );
  it.each([
    'fresh',
    'ignored-included',
    'before-exit-edit',
    'during-commit-edit',
    'clean-filter',
    'eol',
    'assume-unchanged',
    'filemode',
  ] as const)(
    'binds the genuine final to the actual submitted revision: %s',
    async (mode) => {
      const fixture = await executionFixture(
        mode === 'ignored-included'
          ? `${managedConfig}  workspace: { include: [ignored.txt] }\n`
          : managedConfig,
      );
      const { h } = fixture;
      let client: Worker | undefined;
      try {
        const { state, group, attempt, token } = await heldImplementation(h);
        const tree = inputOptions(h, state, group).worktree;
        writeFileSync(join(tree, 'lib.ts'), 'export const value = 2;\n');
        if (mode === 'ignored-included') {
          writeFileSync(join(tree, '.gitignore'), 'ignored.txt\n');
          writeFileSync(join(tree, 'ignored.txt'), 'fresh checked included input\n');
        }
        if (mode === 'clean-filter') {
          await git(tree, 'config', 'filter.upper.clean', 'tr a-z A-Z');
          writeFileSync(join(tree, '.gitattributes'), 'lib.ts filter=upper\n');
        }
        if (mode === 'eol') {
          writeFileSync(join(tree, '.gitattributes'), 'lib.ts text eol=lf\n');
          writeFileSync(join(tree, 'lib.ts'), 'export const value = 2;\r\n');
        }
        if (mode === 'assume-unchanged')
          await git(tree, 'update-index', '--assume-unchanged', 'lib.ts');
        if (mode === 'filemode') {
          await git(tree, 'config', 'core.filemode', 'false');
          chmodSync(join(tree, 'lib.ts'), 0o755);
        }
        const head = await git(tree, 'rev-parse', 'HEAD');
        const submittedRef = groupRef(state.run, group.slug);
        const previousRef = await git(tree, 'rev-parse', submittedRef);
        client = await worker(h, token);
        const { receiptId } = value<WorkerCheckResult>(
          await client.call('request', { checkId: 'gate' }),
        );
        await fixture.finish(0, 0);
        await until('fresh completed final', async () => {
          const status = value<WorkerCheckStatus>(await client!.call('status', { receiptId }));
          return status.status === 'passed' && status.freshness.status === 'fresh';
        });
        const receipt = structuredClone(state.verificationReceipts![0]);
        await h.call('report', {
          token,
          verdict: 'done',
          summary: 'Verified submitted change',
          feedback: null,
          questions: null,
          implementation: { files: ['lib.ts'], resolutions: [], checks: [{ receiptId }] },
        });
        h.script({ review: [{ review: { findings: [], resolved: [] } }] });
        if (mode === 'before-exit-edit') writeFileSync(join(tree, 'lib.ts'), 'post-check edit\n');
        if (mode === 'during-commit-edit')
          observeGit((call) => {
            if (call.cwd === tree && call.args[0] === 'commit')
              writeFileSync(join(tree, 'lib.ts'), 'edit during daemon commit\n');
          });
        h.open('implementation');
        await until(
          'commit handoff settled',
          () => attempt.report?.handoff === 'accepted' || attempt.status === 'failed',
        );
        if (mode === 'fresh' || mode === 'ignored-included') {
          expect(attempt.report?.handoff).toBe('accepted');
          expect(await git(tree, 'rev-parse', 'HEAD')).not.toBe(head);
          expect(await git(tree, 'show', 'HEAD:lib.ts')).toBe('export const value = 2;');
          if (mode === 'ignored-included')
            expect(await git(tree, 'show', 'HEAD:ignored.txt')).toBe(
              'fresh checked included input',
            );
          await until('review settled the submitted candidate', () =>
            group.attempts.some(
              (one) =>
                one.stepId === 'review' &&
                (one.report?.handoff === 'accepted' || one.status === 'failed'),
            ),
          );
          expect(group.attempts.find((one) => one.stepId === 'review')).toMatchObject({
            status: 'finished',
            report: { verdict: 'done', handoff: 'accepted' },
          });
        } else {
          expect(attempt.status).toBe('failed');
          expect(attempt.report?.handoff).not.toBe('accepted');
          expect(group.attempts.some((one) => one.stepId === 'review')).toBe(false);
          expect(await git(tree, 'rev-parse', submittedRef)).toBe(previousRef);
        }
        expect(state.verificationReceipts![0]).toEqual(receipt);
      } finally {
        observeGit(null);
        await client?.close();
        await h.close();
      }
    },
    30_000,
  );
});
