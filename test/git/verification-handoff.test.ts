import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { git, runGit } from '../../src/platform/git/runner.ts';
import {
  readVerificationHandoff,
  verifyVerificationHandoff,
} from '../../src/platform/git/verification/handoff.ts';
import { verifySubmittedWorktree } from '../../src/platform/git/verification/submitted.ts';
import { commitAll } from '../../src/platform/git/workspace.ts';

async function repository() {
  const tree = await mkdtemp(join(tmpdir(), 'aip-handoff-'));
  await git(tree, 'init', '-q');
  await git(tree, 'config', 'user.name', 'Test');
  await git(tree, 'config', 'user.email', 'test@example.invalid');
  return tree;
}

async function stage(tree: string, path: string, content: string): Promise<string> {
  await writeFile(join(tree, path), content);
  const oid = (
    await runGit(tree, ['hash-object', '-w', '--stdin'], { input: content })
  ).stdout.trim();
  await git(tree, 'update-index', '--add', '--cacheinfo', '100644', oid, path);
  return oid;
}

async function commit(tree: string, parent?: string): Promise<string> {
  const root = await git(tree, 'write-tree');
  const oid = await git(tree, 'commit-tree', root, ...(parent ? ['-p', parent] : []), '-m', 'Test');
  await git(tree, 'update-ref', 'HEAD', oid);
  return oid;
}

it('rejects an excluded staged path left in the checked checkout but omitted from the commit', async () => {
  const tree = await repository();
  try {
    await stage(tree, 'source.ts', 'checked source\n');
    const base = await commit(tree);
    await stage(tree, 'excluded.ts', 'checked but excluded\n');
    const before = await readVerificationHandoff(tree, []);
    await git(tree, 'update-index', '--force-remove', 'excluded.ts');
    await commit(tree, base);
    const after = await readVerificationHandoff(tree, []);
    expect(after.content).toBe(before.content);
    await expect(verifyVerificationHandoff(tree, 'HEAD', before, after)).rejects.toThrow(
      /submitted paths differ/,
    );
  } finally {
    await rm(tree, { recursive: true, force: true });
  }
});

it.each(['blob', 'commit'] as const)(
  'does not authenticate replacement %s objects',
  async (kind) => {
    const tree = await repository();
    try {
      const original = await stage(tree, 'source.ts', 'unchecked original\n');
      const head = await commit(tree);
      const replacement = await stage(tree, 'source.ts', 'checked replacement\n');
      if (kind === 'blob') await git(tree, 'replace', original, replacement);
      else await git(tree, 'replace', head, await commit(tree, head));
      await expect(verifySubmittedWorktree(tree, head, ['source.ts'])).rejects.toThrow(
        /submitted tree bytes differ/,
      );
    } finally {
      await rm(tree, { recursive: true, force: true });
    }
  },
);

it('accepts an exact raw tree while retaining ignored non-submitted inputs', async () => {
  const tree = await repository();
  try {
    await stage(tree, '.gitignore', 'ignored.txt\n');
    await stage(tree, 'source.ts', 'checked source\n');
    await commit(tree);
    await writeFile(join(tree, 'ignored.txt'), 'checked but not submitted\n');
    const before = await readVerificationHandoff(tree, []);
    await expect(verifyVerificationHandoff(tree, 'HEAD', before, before)).resolves.toBeUndefined();
  } finally {
    await rm(tree, { recursive: true, force: true });
  }
});

it('accepts a new ignored file explicitly included by commitAll', async () => {
  const tree = await repository();
  try {
    await stage(tree, '.gitignore', 'ignored.txt\n');
    await stage(tree, 'source.ts', 'checked source\n');
    await commit(tree);
    await writeFile(join(tree, 'ignored.txt'), 'checked and submitted\n');
    const include = ['ignored.txt'];
    const before = await readVerificationHandoff(tree, [], include);
    expect(before.paths).toContain('ignored.txt');
    expect(await commitAll(tree, 'Submit included source', null, include)).not.toBeNull();
    const after = await readVerificationHandoff(tree, [], include);
    await expect(verifyVerificationHandoff(tree, 'HEAD', before, after)).resolves.toBeUndefined();
  } finally {
    await rm(tree, { recursive: true, force: true });
  }
});
