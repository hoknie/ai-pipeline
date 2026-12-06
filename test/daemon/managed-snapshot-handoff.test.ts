import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { VerificationExecutionPort } from '../../src/feature/runs/ports/verification/execution.ts';
import type { VerificationInputsProvider } from '../../src/feature/runs/services/verification/context.ts';
import type { Group, RunState } from '../../src/feature/runs/types/index.ts';
import type { VerificationSnapshotWitness } from '../../src/feature/runs/types/verification/snapshot.ts';
import type { WorkerCheckResult } from '../../src/feature/runs/types/verification/worker.ts';
import { git, observeGit } from '../../src/platform/git/runner.ts';
import { captureVerificationSnapshot } from '../../src/platform/git/verification/snapshot.ts';
import { harness, until, type Harness } from './harness.ts';
import {
  heldImplementation,
  inputOptions,
  managedConfig,
  value,
  worker,
  type Worker,
} from './managed-checks-helpers.ts';

async function snapshotFixture() {
  let h: Harness;
  let witness: VerificationSnapshotWitness | undefined;
  const options = (state: RunState, group: Group) => ({
    ...inputOptions(h, state, group),
    isolation: 'snapshot' as const,
    snapshotWitness: witness,
  });
  const verificationInputs: VerificationInputsProvider = {
    async acquire(state, group) {
      return { options: () => options(state, group), release() {} };
    },
  };
  const verificationExecution: VerificationExecutionPort = {
    capabilityGap: () => null,
    async supports(state, group) {
      witness = await captureVerificationSnapshot(inputOptions(h, state, group).worktree);
      return {
        options: options(state, group),
        redaction: { secrets: [], redactionSafe: true },
        async release() {},
      };
    },
    async register() {
      return {
        async start({ fence, output }) {
          await fence();
          await output('stdout', Buffer.from('parsed immutable fixture\n'));
          return { exitCode: 0, signal: null };
        },
        async stop() {},
        async release() {},
      };
    },
    async reconcile() {},
  };
  const dependencies = { verificationInputs, verificationExecution };
  h = await harness(managedConfig, {}, dependencies);
  return {
    h,
    forget() {
      witness = undefined;
    },
  };
}

describe('memory-only snapshot final handoff', () => {
  it.each(['fresh', 'staging-aba', 'other-blob-aba', 'other-source-edit', 'witness-lost'] as const)(
    'binds all immutable source bytes to the submitted Git objects: %s',
    async (mode) => {
      const fixture = await snapshotFixture();
      const { h } = fixture;
      let client: Worker | undefined;
      try {
        const { state, group, attempt, token } = await heldImplementation(h);
        const tree = inputOptions(h, state, group).worktree;
        const source = join(tree, 'lib.ts');
        const a = 'export const value = "A";\n';
        const b = 'export const value = "B";\n';
        writeFileSync(source, a);
        const attacked = mode === 'other-blob-aba' ? join(tree, 'helper.ts') : source;
        writeFileSync(attacked, a);
        client = await worker(h, token);
        const { receiptId } = value<WorkerCheckResult>(
          await client.call('request', { checkId: 'gate' }),
        );
        await until(
          'snapshot final passed',
          () => state.verificationReceipts?.[0]?.status === 'passed',
        );
        if (mode === 'other-source-edit')
          writeFileSync(join(tree, 'not-the-parser-input'), 'unverified\n');
        if (mode === 'witness-lost') fixture.forget();
        const submit = h.call('report', {
          token,
          verdict: 'done',
          summary: 'snapshot verified',
          feedback: null,
          questions: null,
          implementation: { files: ['lib.ts'], resolutions: [], checks: [{ receiptId }] },
        });
        if (mode === 'other-source-edit' || mode === 'witness-lost') {
          await expect(submit).rejects.toThrow(/unknown|stale|snapshot/);
          expect(attempt.report).toBeNull();
          return;
        }
        await submit;
        h.script({ review: [{ review: { findings: [], resolved: [] } }] });
        let staged = false;
        let committed = false;
        if (mode === 'staging-aba' || mode === 'other-blob-aba')
          observeGit((call) => {
            if (call.cwd !== tree) return;
            if (call.args[0] === 'add') {
              staged = true;
              writeFileSync(attacked, b);
            }
            if (staged && call.args[0] === 'rev-parse' && call.args[1] === 'HEAD') {
              committed = true;
              writeFileSync(attacked, a);
            }
            // Fool the mutable diff endpoint while keeping both handoff samples at A.
            if (committed && call.args[0] === 'diff' && call.args[1] === '--quiet')
              writeFileSync(attacked, b);
            if (committed && call.args[0] === 'ls-tree' && call.args[3] !== 'HEAD')
              writeFileSync(attacked, a);
          });
        h.open('implementation');
        await until(
          'snapshot handoff settled',
          () => attempt.report?.handoff === 'accepted' || attempt.status === 'failed',
        );
        if (mode === 'fresh') {
          expect(attempt.report?.handoff).toBe('accepted');
          expect(await git(tree, 'show', 'HEAD:lib.ts')).toBe(a.trim());
          await until('snapshot candidate review accepted', () =>
            group.attempts.some(
              (one) => one.stepId === 'review' && one.report?.handoff === 'accepted',
            ),
          );
        } else {
          observeGit(null);
          expect(staged && committed).toBe(true);
          expect(
            await git(tree, 'show', `HEAD:${mode === 'other-blob-aba' ? 'helper.ts' : 'lib.ts'}`),
          ).toBe(b.trim());
          expect(attempt.reason).toEqual({
            kind: 'git',
            message: expect.stringContaining('submitted tree bytes'),
          });
          expect(attempt.report?.handoff).not.toBe('accepted');
          expect(group.attempts.some((one) => one.stepId === 'review')).toBe(false);
        }
      } finally {
        observeGit(null);
        await client?.close();
        await h.close();
      }
    },
    30_000,
  );
});
