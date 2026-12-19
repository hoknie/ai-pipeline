import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  collectVerificationInputs,
  type VerificationInputOptions,
} from '../../../src/feature/runs/services/effects/verification-inputs/index.ts';
import { compareVerificationFingerprints } from '../../../src/feature/runs/types/verification/fingerprint.ts';
import { observeGit, runGit } from '../../../src/platform/git/runner.ts';
import { readGitVerificationInputs } from '../../../src/platform/git/verification/inputs.ts';
import { captureVerificationSnapshot } from '../../../src/platform/git/verification/snapshot.ts';
import {
  verificationFileDigest,
  verificationInputBudget,
  verificationInputLimits,
} from '../../../src/platform/git/verification/bounded.ts';
import { copyTemplateRepo } from '../../fixtures/template-repo.ts';

let directory: string;
let options: VerificationInputOptions;
const secret = 'private-low-entropy-value';

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aip-verification-'));
  const worktree = join(directory, 'repo');
  copyTemplateRepo(worktree, '', {
    'source.ts': 'source',
    'package.json': '{}',
    'package-lock.json': '{}',
    '.gitignore': 'output/\ninput/\n',
  });
  await mkdir(join(worktree, 'output'));
  await mkdir(join(worktree, 'input'));
  await mkdir(join(worktree, 'subdir'));
  await writeFile(join(directory, 'node'), 'tool executable bytes');
  options = {
    worktree,
    argv: ['node', '--test', 'source.ts'],
    cwd: '.',
    invocationApproved: true,
    secretValues: [secret],
    environment: { TOKEN: secret },
    configuration: { setting: 'value' },
    checkCatalogRevision: 'catalog-1',
    planRevision: 'plan-1',
    toolchain: {
      schemaVersion: 1,
      resolvedExecutable: join(directory, 'node'),
      version: '24',
      digest: 'binary-1',
    },
    externalInputs: {},
    dependenciesComplete: true,
    provenIgnoredOutputs: ['output'],
    isolation: 'exclusive',
    key: { version: 'daemon-key-1', bytes: new Uint8Array(32).fill(79) },
  };
});

afterEach(async () => {
  observeGit(null);
  await rm(directory, { recursive: true, force: true });
});

const collect = () => collectVerificationInputs(options);
const git = async (...args: string[]) => (await runGit(options.worktree, args)).stdout.trim();

describe('authenticated verification inputs in a real worktree', () => {
  it.each(['checkCatalogRevision', 'planRevision', 'unitRevision', 'inputRev'] as const)(
    'binds accepted %s independently',
    async (field) => {
      options.unitRevision = 'u3';
      options.inputRev = 'i9';
      const before = await collect();
      expect(before.complete).toBe(true);
      options[field] = 'changed-independent-revision';
      expect(compareVerificationFingerprints(before, await collect()).status).toBe('stale');
    },
  );
  it('does not infer snapshot isolation from endpoint equality without a retained witness', async () => {
    options.isolation = 'snapshot';
    const result = await collect();
    expect(result.complete).toBe(false);
    expect(result.reasons).toContain('snapshot-unproven');
  });

  it('authenticates a complete memory witness and its identity', async () => {
    options.isolation = 'snapshot';
    options.snapshotWitness = await captureVerificationSnapshot(
      options.worktree,
      options.provenIgnoredOutputs,
    );
    const before = await collect();
    expect(before.complete).toBe(true);
    options.snapshotWitness = { ...options.snapshotWitness, id: 'different-memory-witness' };
    expect(compareVerificationFingerprints(before, await collect()).status).toBe('stale');
  });

  it('gives unchanged source snapshots the same identity for request singleflight', async () => {
    const first = await captureVerificationSnapshot(options.worktree, options.provenIgnoredOutputs);
    const second = await captureVerificationSnapshot(
      options.worktree,
      options.provenIgnoredOutputs,
    );
    expect(second.id).toBe(first.id);
    expect(second).toEqual(first);
  });

  it.each(['manifest', 'other-source'] as const)(
    'requires the entire snapshot, including %s',
    async (fault) => {
      options.isolation = 'snapshot';
      options.snapshotWitness = await captureVerificationSnapshot(
        options.worktree,
        options.provenIgnoredOutputs,
      );
      if (fault === 'manifest') options.snapshotWitness = { ...options.snapshotWitness, files: [] };
      else await writeFile(join(options.worktree, 'package-lock.json'), '{"changed":true}');
      const result = await collect();
      expect(result.complete).toBe(false);
      expect(result.reasons).toContain('snapshot-unproven');
    },
  );
  it('is fresh only with complete facts and proven isolation', async () => {
    await readGitVerificationInputs(options.worktree, options.provenIgnoredOutputs);
    const before = await collect();
    expect(before.complete).toBe(true);
    expect(compareVerificationFingerprints(before, await collect()).status).toBe('fresh');
  });

  it.each(['tree', 'tool'])(
    'rejects oversized sparse %s files before allocating their bytes',
    async (kind) => {
      const path =
        kind === 'tree'
          ? join(options.worktree, 'large-input')
          : options.toolchain.resolvedExecutable;
      await writeFile(path, '');
      await truncate(path, 2 ** 32);
      const result = await collect();
      expect(result.digest).toBeNull();
      expect(result.complete).toBe(false);
      expect(result.reasons).toContain('inputs-unreadable');
      expect(compareVerificationFingerprints(result, result).status).toBe('unknown');
    },
  );

  it('enforces the aggregate byte budget before reading a small file', async () => {
    const budget = verificationInputBudget();
    budget.bytes = verificationInputLimits.totalBytes - 1;
    await expect(
      verificationFileDigest(join(options.worktree, 'source.ts'), budget),
    ).rejects.toThrow('Verification input limit exceeded');
    expect(budget.bytes).toBe(verificationInputLimits.totalBytes - 1);
  });

  it('bounds total tree entries across collection passes', async () => {
    const budget = verificationInputBudget();
    budget.entries = verificationInputLimits.entries;
    await expect(readGitVerificationInputs(options.worktree, [], budget)).rejects.toThrow(
      'Verification input limit exceeded',
    );
  });

  it('retains only fixed-size ephemeral hashes for file content', async () => {
    const path = join(options.worktree, 'input/secret');
    await writeFile(path, secret.repeat(100_000));
    const snapshot = await readGitVerificationInputs(options.worktree, []);
    const fact = snapshot.facts.find(
      (fact) => Array.isArray(fact) && fact[1] === 'input/secret',
    ) as unknown[];
    expect(fact[3]).toBe(createHash('sha256').update(secret.repeat(100_000)).digest('hex'));
    expect(JSON.stringify(snapshot)).not.toContain(secret);
  });

  it.each([{ dependenciesComplete: false }, { isolation: 'unknown' as const }])(
    'requires complete dependencies and isolation: %j',
    async (override) => {
      const before = await collect();
      const unknown = await collectVerificationInputs({ ...options, ...override });
      expect(compareVerificationFingerprints(before, unknown).status).toBe('unknown');
    },
  );

  it.each(['source.ts', 'package.json', 'package-lock.json', 'new.ts', 'input/secret'])(
    'detects worktree, untracked, manifest, lockfile and ignored input drift: %s',
    async (file) => {
      const before = await collect();
      await writeFile(join(options.worktree, file), 'changed');
      expect(compareVerificationFingerprints(before, await collect()).status).toBe('stale');
    },
  );

  it('excludes only proven ignored outputs, not ignored inputs', async () => {
    const before = await collect();
    await writeFile(join(options.worktree, 'output/result'), 'result');
    expect(compareVerificationFingerprints(before, await collect()).status).toBe('fresh');
    const withoutProof = await collectVerificationInputs({ ...options, provenIgnoredOutputs: [] });
    await writeFile(join(options.worktree, 'output/result'), 'changed');
    expect(
      compareVerificationFingerprints(
        withoutProof,
        await collectVerificationInputs({ ...options, provenIgnoredOutputs: [] }),
      ).status,
    ).toBe('stale');
    const invalid = await collectVerificationInputs({
      ...options,
      provenIgnoredOutputs: ['source.ts'],
    });
    expect(invalid.complete).toBe(false);
  });

  it('detects index-only changes while the source bytes remain unchanged', async () => {
    const before = await collect();
    const blob = (
      await runGit(options.worktree, ['hash-object', '-w', '--stdin'], { input: 'staged' })
    ).stdout.trim();
    await git('update-index', '--cacheinfo', `100644,${blob},source.ts`);
    expect(await readFile(join(options.worktree, 'source.ts'), 'utf8')).toBe('source');
    expect(compareVerificationFingerprints(before, await collect()).status).toBe('stale');
  });

  it('detects another HEAD even with the same tree', async () => {
    const before = await collect();
    const tree = await git('rev-parse', 'HEAD^{tree}');
    const head = await git('rev-parse', 'HEAD');
    const next = await git('commit-tree', tree, '-p', head, '-m', 'same tree');
    await git('update-ref', 'HEAD', next);
    expect(await git('rev-parse', 'HEAD^{tree}')).toBe(tree);
    expect(compareVerificationFingerprints(before, await collect()).status).toBe('stale');
  });

  it.each(['delete', 'mode', 'git-config'])('detects %s drift', async (kind) => {
    const before = await collect();
    if (kind === 'delete') await rm(join(options.worktree, 'source.ts'));
    if (kind === 'mode') await chmod(join(options.worktree, 'source.ts'), 0o755);
    if (kind === 'git-config') await git('config', 'verification.setting', 'changed');
    expect(compareVerificationFingerprints(before, await collect()).status).toBe('stale');
  });

  it.each([
    'argv',
    'cwd',
    'environment',
    'configuration',
    'toolchain',
    'external',
    'catalog',
    'plan',
  ])('detects invocation input drift: %s', async (kind) => {
    const before = await collect();
    if (kind === 'argv') options.argv = ['node --test', 'source.ts'];
    if (kind === 'cwd') options.cwd = 'subdir';
    if (kind === 'environment') options.environment = { TOKEN: 'changed' };
    if (kind === 'configuration') options.configuration = { setting: 'changed' };
    if (kind === 'toolchain') options.toolchain = { ...options.toolchain, version: '25' };
    if (kind === 'external') options.externalInputs = { registrySnapshot: 'changed' };
    if (kind === 'catalog') options.checkCatalogRevision = 'catalog-2';
    if (kind === 'plan') options.planRevision = 'plan-2';
    expect(compareVerificationFingerprints(before, await collect()).status).toBe('stale');
  });

  it('invalidates an opaque secret reference independently of its unchanged value', async () => {
    options.externalInputs = { credentialVersion: 'credential-v1' };
    const before = await collect();
    expect(compareVerificationFingerprints(before, await collect()).status).toBe('fresh');
    options.externalInputs = { credentialVersion: 'credential-v2' };
    const after = await collect();
    expect(compareVerificationFingerprints(before, after).status).toBe('stale');
    expect(JSON.stringify({ before, after })).not.toContain(secret);
  });

  it('does not count source edits during or after verification as fresh', async () => {
    const before = await collect();
    await writeFile(join(options.worktree, 'source.ts'), 'check edited its source');
    const after = await collect();
    expect(compareVerificationFingerprints(before, after).status).toBe('stale');
    await writeFile(join(options.worktree, 'source.ts'), 'post-check edit');
    expect(compareVerificationFingerprints(after, await collect()).status).toBe('stale');
  });

  it('marks a tree that moves during collection unknown', async () => {
    let reads = 0;
    observeGit(({ args }) => {
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel' && ++reads === 2)
        writeFileSync(join(options.worktree, 'source.ts'), 'concurrent edit');
    });
    const result = await collect();
    expect(result.complete).toBe(false);
    expect(result.reasons).toContain('inputs-unstable');
    expect(compareVerificationFingerprints(result, result).status).toBe('unknown');
  });

  it('does not assume symlink referents or opaque tools are isolated known inputs', async () => {
    await symlink('../external', join(options.worktree, 'linked'));
    const result = await collect();
    expect(result.reasons).toContain('unsupported-input');
    expect(compareVerificationFingerprints(result, result).status).toBe('unknown');
  });

  it('observes resolved executable bytes even when the supplied version is unchanged', async () => {
    const before = await collect();
    await writeFile(options.toolchain.resolvedExecutable, 'changed executable');
    expect(compareVerificationFingerprints(before, await collect()).status).toBe('stale');
    await rm(options.toolchain.resolvedExecutable);
    expect((await collect()).complete).toBe(false);
  });

  it('refuses a canonical cwd containing a secret through a symlink alias', async () => {
    await mkdir(join(options.worktree, secret));
    await symlink(secret, join(options.worktree, 'alias'));
    options.cwd = 'alias';
    await expect(collect()).rejects.toThrow('Verification invocation is not approved');
  });

  it('refuses a cwd outside the canonical worktree without exposing it', async () => {
    options.cwd = '..';
    const result = await collect();
    expect(result.complete).toBe(false);
    expect(result.digest).toBeNull();
    expect(JSON.stringify(result)).not.toContain(directory);
  });

  it('distinguishes deleted index entries and worktree absence explicitly', async () => {
    const before = await collect();
    await git('update-index', '--force-remove', 'source.ts');
    const stagedDeletion = await collect();
    expect(compareVerificationFingerprints(before, stagedDeletion).status).toBe('stale');
    await rm(join(options.worktree, 'source.ts'));
    const snapshot = await readGitVerificationInputs(
      options.worktree,
      options.provenIgnoredOutputs,
    );
    expect(snapshot.facts).toContainEqual(['missing', 'source.ts']);
    expect(compareVerificationFingerprints(stagedDeletion, await collect()).status).toBe('stale');
  });

  it('stores neither secret values nor enumerable unkeyed digests', async () => {
    await writeFile(join(options.worktree, 'input/secret'), secret);
    const before = await collect();
    const metadata = JSON.stringify(before);
    expect(metadata).not.toContain(secret);
    expect(metadata).not.toContain(createHash('sha256').update(secret).digest('hex'));
    const otherKey = await collectVerificationInputs({
      ...options,
      key: { version: 'daemon-key-1', bytes: new Uint8Array(32).fill(80) },
    });
    expect(otherKey.digest).not.toBe(before.digest);
    const rotated = await collectVerificationInputs({
      ...options,
      key: { ...options.key!, version: 'daemon-key-2' },
    });
    expect(compareVerificationFingerprints(before, rotated).status).toBe('unknown');
    const unavailable = await collectVerificationInputs({ ...options, key: null });
    expect(compareVerificationFingerprints(before, unavailable).status).toBe('unknown');
  });

  it.each(['argv', 'cwd', 'approval'])('refuses secret/unapproved invocation: %s', async (kind) => {
    if (kind === 'argv') options.argv = ['node', secret];
    if (kind === 'cwd') options.cwd = secret;
    if (kind === 'approval') options.invocationApproved = false;
    await expect(collect()).rejects.toThrow('Verification invocation is not approved');
    try {
      await collect();
    } catch (error) {
      expect(String(error)).not.toContain(secret);
      expect(JSON.stringify(error)).not.toContain(secret);
    }
  });

  it('sanitizes filesystem/git errors and never returns a complete missing snapshot', async () => {
    options.worktree = join(directory, secret);
    options.secretValues = [];
    const result = await collect();
    expect(result.complete).toBe(false);
    expect(result.reasons).toContain('inputs-unreadable');
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});
