import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { FileArtifactStorage } from '../../../src/feature/artifacts/repositories/artifact-storage.ts';

const hooks = vi.hoisted(() => ({ reuseTemporary: false }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    renameSync(from: string, to: string) {
      fs.renameSync(from, to);
      // Deterministically model another writer claiming the released temporary name.
      if (hooks.reuseTemporary) fs.writeFileSync(from, 'another writer');
    },
  };
});

const roots: string[] = [];
afterEach(() => {
  hooks.reuseTemporary = false;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('does not remove a temporary name reused after successful publication', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aip-artifact-cleanup-'));
  roots.push(root);
  const storage = new FileArtifactStorage(join(root, 'artifacts'));
  hooks.reuseTemporary = true;
  const uri = await storage.put('run1', 'note', Buffer.from('published'));
  const temporary = join(storage.root, 'run1', `note.${process.pid}.tmp`);
  expect(await storage.get(uri)).toEqual(Buffer.from('published'));
  expect(readFileSync(temporary, 'utf8')).toBe('another writer');
});

it('still removes its own temporary file when publication fails', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aip-artifact-cleanup-'));
  roots.push(root);
  const storage = new FileArtifactStorage(join(root, 'artifacts'));
  const destination = join(storage.root, 'run1', 'note');
  mkdirSync(destination, { recursive: true });
  writeFileSync(join(destination, 'kept'), 'existing destination');
  await expect(storage.put('run1', 'note', Buffer.from('unpublished'))).rejects.toThrow();
  expect(existsSync(`${destination}.${process.pid}.tmp`)).toBe(false);
  expect(readFileSync(join(destination, 'kept'), 'utf8')).toBe('existing destination');
});
