import { createHash } from 'node:crypto';
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { observeGit, runGit } from '../../src/platform/git/runner.ts';
import { verificationInputLimits } from '../../src/platform/git/verification/bounded.ts';
import { verifySnapshotSubmission } from '../../src/platform/git/verification/snapshot.ts';
import { copyTemplateRepo } from '../fixtures/template-repo.ts';

describe('immutable snapshot submission read budgets', () => {
  it.each(['blob-bytes', 'tree-entries'] as const)(
    'rejects malicious %s before reading blob contents',
    async (mode) => {
      const directory = await mkdtemp(join(tmpdir(), 'aip-submitted-bounds-'));
      const repo = join(directory, 'repo');
      try {
        copyTemplateRepo(repo, '', { seed: 'seed\n' });
        const source = join(repo, 'source.mjs');
        await writeFile(source, '');
        if (mode === 'blob-bytes') await truncate(source, verificationInputLimits.fileBytes + 1);
        const object = (await runGit(repo, ['hash-object', '-w', source])).stdout.trim();
        const count = mode === 'tree-entries' ? verificationInputLimits.entries + 1 : 1;
        const paths = Array.from({ length: count }, (_, index) => `source-${index}.mjs`);
        const tree = (
          await runGit(repo, ['mktree'], {
            input: paths.map((path) => `100644 blob ${object}\t${path}\n`).join(''),
          })
        ).stdout.trim();
        const commit = (
          await runGit(repo, ['commit-tree', tree], { input: 'hostile fixture\n' })
        ).stdout.trim();
        let blobReads = 0;
        observeGit((call) => {
          if (call.cwd === repo && call.args[0] === 'cat-file' && call.args[1] === 'blob')
            blobReads++;
        });
        await expect(
          verifySnapshotSubmission(repo, commit, {
            id: 'memory-test-witness',
            facts: [],
            submittedPaths: paths.sort(),
            files: paths.map((path) => ({
              path,
              mode: 0o644,
              digest: createHash('sha256').update('').digest('hex'),
            })),
          }),
        ).rejects.toThrow(mode === 'blob-bytes' ? /byte limit/ : /entry limit/);
        expect(blobReads).toBe(0);
      } finally {
        observeGit(null);
        await rm(directory, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
