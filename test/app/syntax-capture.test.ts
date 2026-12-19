import { createHash, createHmac } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Attempt, Group, RunState } from '../../src/feature/runs/types/index.ts';
import type { VerificationPolicyV1 } from '../../src/feature/swarm-config/types/index.ts';
import {
  captureSyntaxInputs,
  syntaxDefinition,
  syntaxKey,
} from '../../src/app/verification/syntax-capture.ts';
import { syntaxVerification } from '../../src/app/verification/syntax-backend.ts';
import { compareVerificationFingerprints } from '../../src/feature/runs/types/verification/fingerprint.ts';

const mocks = vi.hoisted(() => ({ tree: '', snapshot: vi.fn() }));
vi.mock('../../src/feature/runs/services/index.ts', () => ({
  worktreePath: () => mocks.tree,
  authorizeCheck: vi.fn(),
}));
vi.mock('../../src/platform/git/verification/snapshot.ts', () => ({
  captureVerificationSnapshot: mocks.snapshot,
}));

const definition = {
  id: 'syntax',
  command: 'aip-module-syntax --parse module.mjs',
  argv: ['aip-module-syntax', '--parse', 'module.mjs'],
  cwd: '.',
} as VerificationPolicyV1['checks'][number];
const state = { run: { config: { workspace: { include: [] } } } } as unknown as RunState;
const attempt = {
  input: { review: { verification: { revision: 'v1' }, revision: 1 } },
} as unknown as Attempt;
const group = {} as Group;
const key = Promise.resolve({ version: 'test', bytes: Buffer.alloc(32) });
const control = () => ({ signal: new AbortController().signal, deadline: Date.now() + 5000 });

afterEach(async () => {
  if (mocks.tree) await rm(mocks.tree, { recursive: true, force: true });
  mocks.tree = '';
  mocks.snapshot.mockReset();
});

describe('truthful bounded module parser admission', () => {
  it('keeps persisted keys comparable but treats a missing key on restart as unknown', async () => {
    mocks.tree = await mkdtemp(join(tmpdir(), 'aip-syntax-key-'));
    const fingerprint = (key: Awaited<ReturnType<typeof syntaxKey>>, input = 'same inputs') => ({
      schemaVersion: 1 as const,
      keyVersion: key.version,
      digest: createHmac('sha256', key.bytes).update(input).digest('hex'),
      complete: true,
      isolation: 'snapshot' as const,
      reasons: [],
    });
    const original = await syntaxKey(mocks.tree);
    const recorded = fingerprint(original);
    const restarted = await syntaxKey(mocks.tree);
    expect(compareVerificationFingerprints(recorded, fingerprint(restarted))).toEqual({
      status: 'fresh',
      reasons: [],
    });
    expect(
      compareVerificationFingerprints(recorded, fingerprint(restarted, 'changed inputs')),
    ).toEqual({ status: 'stale', reasons: ['inputs-changed'] });

    await rm(join(mocks.tree, 'syntax-key'));
    const replacement = await syntaxKey(mocks.tree);
    expect(replacement.bytes).not.toEqual(original.bytes);
    expect(compareVerificationFingerprints(recorded, fingerprint(replacement))).toEqual({
      status: 'unknown',
      reasons: ['key-mismatch'],
    });
  });

  it('rejects Node CLI catalog entries rather than substituting the VM parser', async () => {
    const cli = {
      ...definition,
      command: 'node --check module.mjs',
      argv: ['node', '--check', 'module.mjs'],
    };
    expect(syntaxDefinition(cli)).toBe(false);
    expect(syntaxDefinition(definition)).toBe(true);
    await expect(
      syntaxVerification('unused').execution.supports(state, group, attempt, cli, control()),
    ).rejects.toThrow('node --check CLI evidence is unavailable');
    expect(mocks.snapshot).not.toHaveBeenCalled();
  });

  it('rejects an unwritten FIFO promptly without waiting for a writer', async () => {
    mocks.tree = await mkdtemp(join(tmpdir(), 'aip-syntax-capture-'));
    await promisify(execFile)('mkfifo', [join(mocks.tree, 'module.mjs')]);
    await expect(
      captureSyntaxInputs(key, state, group, attempt, definition, control()),
    ).rejects.toThrow('bounded tracked module snapshot is unavailable');
    expect(mocks.snapshot).not.toHaveBeenCalled();
  }, 2000);

  it.each(['cancel', 'deadline'] as const)(
    'awaits snapshot acquisition then rejects late %s without admission',
    async (mode) => {
      mocks.tree = await mkdtemp(join(tmpdir(), 'aip-syntax-capture-'));
      await writeFile(join(mocks.tree, 'module.mjs'), 'export const answer = 42;');
      let finish!: (value: unknown) => void;
      let entered!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      mocks.snapshot.mockImplementation(() => {
        entered();
        return new Promise((resolve) => {
          finish = resolve;
        });
      });
      const controller = new AbortController();
      const preparation = { signal: controller.signal, deadline: Date.now() + 5000 };
      const pending = captureSyntaxInputs(key, state, group, attempt, definition, preparation);
      await started;
      if (mode === 'cancel') controller.abort();
      else preparation.deadline = 0;
      let settled = false;
      void pending.catch(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);
      finish({ facts: [], submittedPaths: [] });
      await expect(pending).rejects.toThrow('bounded tracked module snapshot is unavailable');
    },
  );

  it('labels immutable parser evidence with its distinct operation and parser configuration', async () => {
    mocks.tree = await mkdtemp(join(tmpdir(), 'aip-syntax-capture-'));
    const source = 'export const answer = 42;';
    await writeFile(join(mocks.tree, 'module.mjs'), source);
    const digest = createHash('sha256').update(source).digest('hex');
    const index = Buffer.from('100644 blob\tmodule.mjs\0').toString('base64');
    mocks.snapshot.mockResolvedValue({
      facts: [
        ['file', 'module.mjs', 0o100644, digest],
        ['git', 2, index],
      ],
      files: [],
      submittedPaths: ['module.mjs'],
    });
    const captured = await captureSyntaxInputs(key, state, group, attempt, definition, control());
    expect(captured.options.argv).toEqual(definition.argv);
    expect(captured.options.configuration).toEqual({
      backend: 'module-syntax-v1',
      parser: 'vm.SourceTextModule',
      effectiveConfig: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    const changed = structuredClone(state);
    changed.run.provider = 'other';
    const options = async (s: RunState) =>
      (await captureSyntaxInputs(key, s, group, attempt, definition, control())).options
        .configuration;
    expect(await options(structuredClone(state))).toEqual(captured.options.configuration);
    expect(await options(changed)).not.toEqual(captured.options.configuration);
    expect(captured.source.toString()).toBe(source);
  });
});
