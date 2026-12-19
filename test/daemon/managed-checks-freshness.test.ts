import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { git, runGit } from '../../src/platform/git/runner.ts';
import type {
  WorkerCheckResult,
  WorkerCheckStatus,
} from '../../src/feature/runs/types/verification/worker.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation, inputOptions, value, worker } from './managed-checks-helpers.ts';
import { until } from './harness.ts';

it.each([
  'index-only',
  'unstaged',
  'untracked',
  'lockfile',
  'configuration',
  'toolchain',
  'credential-reference',
] as const)(
  'keeps the historical pass but refuses the final report after %s drift',
  async (changed) => {
    let version = 1;
    const secret = 'synthetic-credential-value';
    const f = await executionFixture(undefined, null, {
      configureInputs: (defaults) => ({
        ...defaults,
        environment: { AUTH_TOKEN: secret },
        secretValues: [secret],
        configuration: { revision: changed === 'configuration' ? String(version) : '1' },
        toolchain: {
          ...defaults.toolchain,
          version: changed === 'toolchain' ? `toolchain-${version}` : defaults.toolchain.version,
        },
        externalInputs: {
          credentialVersion: changed === 'credential-reference' ? String(version) : '1',
        },
      }),
    });
    const { h } = f;
    let client: Awaited<ReturnType<typeof worker>> | undefined;
    try {
      const { state, group, attempt, token } = await heldImplementation(h);
      const tree = inputOptions(h, state, group).worktree;
      const source = join(tree, 'lib.ts');
      const lockfile = join(tree, 'package-lock.json');
      writeFileSync(lockfile, '{"lockfileVersion":3}\n');
      await git(tree, 'add', '--', 'package-lock.json');
      const sourceBefore = readFileSync(source);
      client = await worker(h, token);
      const args = { checkId: 'gate' };
      const { receiptId } = value<WorkerCheckResult>(await client.call('request', args));
      await f.finish(0, 0);
      await until('first check completes', () => f.releases === 1);
      const status = async () =>
        value<WorkerCheckStatus>(await client!.call('status', { receiptId }));
      expect(await status()).toMatchObject({ status: 'passed', freshness: { status: 'fresh' } });
      switch (changed) {
        case 'index-only': {
          const blob = (
            await runGit(tree, ['hash-object', '-w', '--stdin'], { input: 'staged\n' })
          ).stdout.trim();
          await git(tree, 'update-index', '--cacheinfo', `100644,${blob},lib.ts`);
          expect(readFileSync(source)).toEqual(sourceBefore);
          break;
        }
        case 'unstaged':
          writeFileSync(source, 'unstaged\n');
          expect(await git(tree, 'diff', '--cached', '--name-only', '--', 'lib.ts')).toBe('');
          break;
        case 'untracked':
          writeFileSync(join(tree, 'new.ts'), 'untracked\n');
          break;
        case 'lockfile':
          writeFileSync(lockfile, '{"lockfileVersion":3,"changed":true}\n');
          break;
        default:
          version++;
      }
      const historical = await status();
      expect(historical).toMatchObject({
        status: 'passed',
        freshness: { status: 'stale' },
        exitCode: 0,
      });
      await expect(
        h.call('report', {
          token,
          verdict: 'done',
          summary: 'An old pass cannot authorize this input',
          implementation: { files: [], resolutions: [], checks: [{ receiptId }] },
        }),
      ).rejects.toThrow(/stale|fresh/);
      expect(attempt.report).toBeNull();
      expect(f.starts).toBe(1);
      const next = value<WorkerCheckResult>(await client.call('request', args));
      expect(next.receiptId).not.toBe(receiptId);
      await f.finish(1, 0);
      await until('new verification released', () => f.releases === 2);
      expect(
        value<WorkerCheckStatus>(await client.call('status', { receiptId: next.receiptId })),
      ).toMatchObject({ status: 'passed', freshness: { status: 'fresh' } });
      expect(JSON.stringify({ historical, receipts: state.verificationReceipts })).not.toContain(
        secret,
      );
    } finally {
      await client?.close();
      await h.close();
    }
  },
  30_000,
);
