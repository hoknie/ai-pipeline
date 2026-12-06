import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { copyTemplateRepo } from '../fixtures/template-repo.ts';
import { git } from '../../src/platform/git/runner.ts';
import type { WorkerCheckResult } from '../../src/feature/runs/types/verification/worker.ts';
import { worktreePath } from '../../src/feature/runs/services/effects/worktrees.ts';
import { harness, until } from './harness.ts';
import {
  heldImplementation,
  managedConfig,
  text,
  value,
  worker,
  type Worker,
} from './managed-checks-helpers.ts';

const config = managedConfig
  .replaceAll('npm run check', 'aip-module-syntax --parse module.mjs')
  .replace('[npm, run, check]', '[aip-module-syntax, --parse, module.mjs]');
const moduleText =
  'throw new Error("module must never be evaluated");\nexport const answer = 42;\n';

describe('default production managed module syntax runtime', () => {
  it('rejects an untracked module despite a tracked tab-suffixed pathname before reservation', async () => {
    const h = await harness(config);
    let client: Worker | undefined;
    try {
      const repository = join(h.repo, '..', 'syntax-tab-repo');
      copyTemplateRepo(repository, config, { 'prefix\tmodule.mjs': moduleText });
      h.repo = repository;
      const { state, group, token } = await heldImplementation(h);
      writeFileSync(join(worktreePath(state, group), 'module.mjs'), moduleText);
      client = await worker(h, token);
      const result = await client.call('request', { checkId: 'gate' });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('bounded tracked module snapshot is unavailable');
      expect(state.verificationReceipts ?? []).toHaveLength(0);
    } finally {
      await client?.close();
      await h.close();
    }
  }, 30_000);

  it('refuses required Node CLI checks before creating a parser receipt or charging admission', async () => {
    const cliConfig = managedConfig
      .replaceAll('npm run check', 'node --check module.mjs')
      .replace('[npm, run, check]', '[node, --check, module.mjs]');
    const h = await harness(cliConfig);
    let client: Worker | undefined;
    try {
      const { state, token } = await heldImplementation(h);
      client = await worker(h, token);
      const result = await client.call('request', { checkId: 'gate' });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('node --check CLI evidence is unavailable');
      expect(state.verificationReceipts ?? []).toHaveLength(0);
    } finally {
      await client?.close();
      await h.close();
    }
  }, 30_000);

  it.each(['valid', 'invalid'] as const)(
    'parses %s source without evaluating it and binds final handoff',
    async (mode) => {
      // No verificationExecution or verificationInputs injection: real default backend.
      const h = await harness(config);
      let client: Worker | undefined;
      try {
        const repository = join(h.repo, '..', 'syntax-repo');
        copyTemplateRepo(repository, config, { 'module.mjs': moduleText });
        h.repo = repository;
        const { state, group, attempt, token } = await heldImplementation(h);
        const tree = worktreePath(state, group);
        if (mode === 'invalid') writeFileSync(join(tree, 'module.mjs'), 'export const = ;\n');
        client = await worker(h, token);
        const { receiptId } = value<WorkerCheckResult>(
          await client.call('request', { checkId: 'gate' }),
        );
        await until('real syntax parser completion', () =>
          Boolean(state.verificationReceipts?.[0]?.completion),
        );
        const receipt = state.verificationReceipts![0]!;
        expect(receipt.id).toBe(receiptId);
        expect(receipt.before).toMatchObject({
          complete: true,
          isolation: 'snapshot',
          reasons: [],
        });
        expect(receipt.completion?.exitCode).toBe(mode === 'valid' ? 0 : 1);
        const submit = h.call('report', {
          token,
          verdict: 'done',
          summary: 'Real immutable module syntax check',
          feedback: null,
          questions: null,
          implementation: { files: ['module.mjs'], resolutions: [], checks: [{ receiptId }] },
        });
        if (mode === 'invalid') {
          expect(receipt.status).not.toBe('passed');
          await expect(submit).rejects.toThrow(/passed|failed|fresh/);
          expect(attempt.report).toBeNull();
          return;
        }
        expect(receipt.status).toBe('passed');
        await submit;
        h.script({ review: [{ review: { findings: [], resolved: [] } }] });
        h.open('implementation');
        await until(
          'real syntax receipt immutable handoff',
          () => attempt.report?.handoff === 'accepted' || attempt.status === 'failed',
        );
        expect(attempt.report?.handoff).toBe('accepted');
        expect(await git(tree, 'show', 'HEAD:module.mjs')).toBe(moduleText.trim());
      } finally {
        await client?.close();
        await h.close();
      }
    },
    30_000,
  );
});
