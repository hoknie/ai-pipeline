import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { FileArtifactStorage } from '../../../src/feature/artifacts/repositories/index.ts';
import { ArtifactService } from '../../../src/feature/artifacts/services/artifacts.ts';
import { CHECKPOINT_LIMIT } from '../../../src/feature/artifacts/types/index.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('refuses a linked storage root before reads, writes or startup cleanup touch its target', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aip-continuation-root-'));
  roots.push(root);
  const foreign = join(root, 'foreign');
  mkdirSync(join(foreign, 'run1'), { recursive: true });
  const neighbour = join(foreign, 'run1', 'note');
  writeFileSync(neighbour, 'neighbour');
  const storage = new FileArtifactStorage(join(root, 'artifacts'));
  symlinkSync(foreign, storage.root);
  const uri = pathToFileURL(join(storage.root, 'run1', 'note')).href;
  expect(await storage.get(uri)).toBeNull();
  await storage.remove(uri);
  await expect(storage.put('run1', 'note', Buffer.from('overwrite'))).rejects.toThrow('root');
  await expect(storage.sweep(new Map())).rejects.toThrow('root');
  await expect(new FileArtifactStorage(storage.root + '/').sweep(new Map())).rejects.toThrow(
    'root',
  );
  expect(readFileSync(neighbour, 'utf8')).toBe('neighbour');
});

it('does not follow or clean up a pre-existing temporary symlink or regular file', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aip-continuation-temp-'));
  roots.push(root);
  const storage = new FileArtifactStorage(join(root, 'artifacts'));
  const kept = await storage.put('run1', 'note', Buffer.from('kept'));
  const neighbour = join(root, 'neighbour');
  writeFileSync(neighbour, 'private');
  const temporary = join(storage.root, 'run1', `note.${process.pid}.tmp`);
  symlinkSync(neighbour, temporary);
  await expect(storage.put('run1', 'note', Buffer.from('bad'))).rejects.toThrow();
  expect(readFileSync(neighbour, 'utf8')).toBe('private');
  expect(existsSync(temporary)).toBe(true);
  rmSync(temporary);
  writeFileSync(temporary, 'pre-existing');
  await expect(storage.put('run1', 'note', Buffer.from('bad'))).rejects.toThrow();
  expect(readFileSync(temporary, 'utf8')).toBe('pre-existing');
  expect(await storage.get(kept)).toEqual(Buffer.from('kept'));
  await storage.sweep(new Map([['run1', [kept]]]));
  expect(existsSync(temporary)).toBe(false);
  expect(readFileSync(neighbour, 'utf8')).toBe('private');
});

it('validates checkpoint URI run/id ownership and physical bytes rather than metadata alone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aip-continuation-checkpoint-'));
  roots.push(root);
  const storage = new FileArtifactStorage(join(root, 'artifacts'));
  const own = await storage.put('run1', 'checkpoint', Buffer.from('own checkpoint'));
  const foreign = await storage.put('run2', 'checkpoint', Buffer.from('foreign checkpoint'));
  const other = await storage.put('run1', 'other', Buffer.from('other checkpoint'));
  const record = {
    id: 'checkpoint',
    runId: 'run1',
    group: 'g1',
    step: 'code',
    specialist: 'coder',
    seq: 1,
    fileName: 'checkpoint.md',
    size: 1,
    uri: own,
    createdAt: 100,
  };
  const service = new ArtifactService({
    artifacts: { artifacts: () => [record] },
    storages: [storage],
  } as unknown as ConstructorParameters<typeof ArtifactService>[0]);
  const query = { runId: 'run1', group: 'g1', step: 'code', specialist: 'coder', beforeSeq: 2 };
  expect(await service.checkpoint(query)).toMatchObject({ text: 'own checkpoint' });
  for (const uri of [foreign, other]) {
    record.uri = uri;
    expect(await service.checkpoint(query)).toBeNull();
  }
  record.uri = foreign;
  record.id = '../run2/checkpoint';
  expect(await service.checkpoint(query)).toBeNull();
  record.id = 'checkpoint';
  record.uri = own;
  record.runId = 'run2';
  expect(await service.checkpoint(query)).toBeNull();
  record.runId = 'run1';
  await storage.put('run1', 'checkpoint', Buffer.alloc(CHECKPOINT_LIMIT * 4 + 1, 'x'));
  expect(await service.checkpoint(query)).toBeNull();
  await storage.put('run1', 'checkpoint', Buffer.from('x'.repeat(CHECKPOINT_LIMIT + 1)));
  expect(await service.checkpoint(query)).toBeNull();
});

it('advisory storage never follows a foreign run-directory or file link during reading or cleanup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aip-continuation-storage-'));
  roots.push(root);
  const storage = new FileArtifactStorage(join(root, 'artifacts'));
  const foreign = join(root, 'foreign');
  mkdirSync(foreign);
  writeFileSync(join(foreign, 'checkpoint'), 'private foreign state');
  const kept = await storage.put('run2', 'note', Buffer.from('other run note'));
  symlinkSync(foreign, join(storage.root, 'run1'));
  const injected = pathToFileURL(join(storage.root, 'run1', 'checkpoint')).href;
  expect(await storage.get(injected)).toBeNull();
  await storage.remove(injected);
  await storage.sweep(
    new Map([
      ['run1', [injected]],
      ['run2', [kept]],
    ]),
  );
  expect(readFileSync(join(foreign, 'checkpoint'), 'utf8')).toBe('private foreign state');
  expect(await storage.get(kept)).toEqual(Buffer.from('other run note'));
  symlinkSync(join(foreign, 'checkpoint'), join(storage.root, 'run2', 'link'));
  expect(await storage.get(pathToFileURL(join(storage.root, 'run2', 'link')).href)).toBeNull();
  await storage.sweep(new Map([['run2', [kept]]]));
  expect(readFileSync(join(foreign, 'checkpoint'), 'utf8')).toBe('private foreign state');
  await expect(storage.put('../foreign', 'checkpoint', Buffer.from('overwrite'))).rejects.toThrow(
    'scope',
  );
});
