import { mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VerificationLogsService } from '../../../src/feature/artifacts/services/verification-logs.ts';
import { VerificationLogStorage } from '../../../src/feature/artifacts/repositories/verification-log-storage.ts';
import {
  VERIFICATION_LOG_PAGE_MAX,
  type VerificationLogScope,
} from '../../../src/feature/runs/types/index.ts';

const scope: VerificationLogScope = {
  runId: 'run',
  groupId: 'group',
  stepId: 'step',
  unitId: 'unit',
  attemptSeq: 1,
  generation: 1,
  invocationId: 'invocation',
};
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function setup(
  quotas: { objectQuota?: number; groupQuota?: number; chunkQuota?: number } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'aip-logs-'));
  directories.push(directory);
  let allowed = true;
  const dependencies = {
    storage: new VerificationLogStorage(directory),
    ...quotas,
    authorize: (subject: string, candidate: VerificationLogScope) =>
      allowed &&
      subject === 'owner' &&
      candidate.runId === scope.runId &&
      candidate.groupId === scope.groupId &&
      candidate.attemptSeq === scope.attemptSeq,
  };
  return {
    directory,
    storage: dependencies.storage,
    logs: new VerificationLogsService(dependencies),
    reopen: () => new VerificationLogsService(dependencies),
    revoke: () => {
      allowed = false;
    },
  };
}
const bytes = (text: string) => Buffer.from(text);
const options = { secrets: [], redactionSafe: true };

describe('protected verification logs', () => {
  it.each(['missing', 'throwing'] as const)(
    'preserves a whole run on a %s manifest read',
    async (failure) => {
      const { logs, storage, directory } = await setup();
      const id = await logs.begin(scope, options);
      await logs.append(id, 'stdout', bytes('keep evidence'));
      const descriptor = await logs.seal(id);
      const before = await readdir(join(directory, 'run'));
      const get = vi.spyOn(storage, 'get');
      if (failure === 'missing') get.mockResolvedValueOnce(null);
      else get.mockRejectedValueOnce(new Error('temporary read failure'));
      await logs.sweep(['run'], [id]);
      get.mockRestore();
      expect(await readdir(join(directory, 'run'))).toEqual(before);
      expect(await logs.verify(descriptor)).toBe(true);
    },
  );

  it('returns requested chunks and checks overall integrity even at EOF', async () => {
    const { logs, storage, reopen, directory } = await setup();
    const id = await logs.begin(scope, options);
    await logs.append(id, 'stdout', bytes('abc'));
    await logs.append(id, 'stdout', bytes('def'));
    await logs.append(id, 'stderr', bytes('unrelated'));
    const descriptor = await logs.seal(id);
    const restarted = reopen();
    const get = vi.spyOn(storage, 'get');
    const page = await restarted.page('owner', scope, id, 'stdout', 3, 3);
    expect(Buffer.from(page.base64, 'base64').toString()).toBe('def');
    expect(get.mock.calls.map(([uri]) => uri)).toEqual([
      storage.uri('run', id),
      storage.uri('run', `${id}_stdout_1`),
      storage.uri('run', id),
      storage.uri('run', `${id}_stdout_0`),
      storage.uri('run', `${id}_stdout_1`),
      storage.uri('run', `${id}_stderr_0`),
    ]);
    get.mockClear();
    await restarted.page('owner', scope, id, 'stdout', 6, 3);
    expect(get.mock.calls.map(([uri]) => uri)).toEqual([
      storage.uri('run', id),
      storage.uri('run', id),
      storage.uri('run', `${id}_stdout_0`),
      storage.uri('run', `${id}_stdout_1`),
      storage.uri('run', `${id}_stderr_0`),
    ]);
    await writeFile(join(directory, 'run', `${id}_stderr_0`), bytes('corrupt'));
    expect(await restarted.verify(descriptor)).toBe(false);
    get.mockRestore();
  });

  it.each(['missing', 'corrupt'] as const)(
    'marks all available pages incomplete after an early chunk is %s',
    async (failure) => {
      const { logs, directory, reopen } = await setup();
      const id = await logs.begin(scope, options);
      await logs.append(id, 'stdout', bytes('early'));
      await logs.append(id, 'stdout', bytes('later'));
      await logs.append(id, 'stderr', bytes('other'));
      await logs.seal(id);
      const restarted = reopen();
      const chunk = join(directory, 'run', `${id}_stdout_0`);
      if (failure === 'missing') await rm(chunk);
      else await writeFile(chunk, bytes('wrong'));
      const metadata = await restarted.metadata('owner', scope, id);
      expect(metadata).toMatchObject({ complete: false, losses: ['integrity-unavailable'] });
      for (const [stream, offset, expected] of [
        ['stdout', 5, 'later'],
        ['stdout', 10, ''],
        ['stderr', 0, 'other'],
        ['stderr', 5, ''],
      ] as const) {
        const page = await restarted.page('owner', scope, id, stream, offset, 100);
        expect(page).toMatchObject({
          complete: metadata.complete,
          losses: metadata.losses,
          eof: true,
        });
        expect(Buffer.from(page.base64, 'base64').toString()).toBe(expected);
      }
    },
  );

  it('bounds tiny-write object count independently of byte quota and reports overflow', async () => {
    const { logs, directory, reopen } = await setup({ objectQuota: 100, chunkQuota: 3 });
    const id = await logs.begin(scope, options);
    for (let index = 0; index < 12; index++) await logs.append(id, 'stdout', bytes('x'));
    const descriptor = await logs.seal(id);
    expect(descriptor).toMatchObject({
      complete: false,
      losses: ['overflow'],
      streams: { stdout: { receivedBytes: 12, storedBytes: 3 } },
    });
    expect(await readdir(join(directory, 'run'))).toHaveLength(4);
    expect(await reopen().verify(descriptor)).toBe(false);
  });
  it('authoritative reachability removes sealed orphans but preserves active pending streams', async () => {
    const { logs, directory } = await setup();
    const kept = await logs.seal(await logs.begin(scope, options));
    const orphan = await logs.seal(await logs.begin(scope, options));
    const active = await logs.begin(scope, options);
    await logs.append(active, 'stdout', bytes('in flight'));
    await logs.sweep(['run'], [kept.logRef]);
    expect(await logs.verify(kept)).toBe(true);
    expect(await logs.verify(orphan)).toBe(false);
    expect(await readFile(join(directory, 'run', `${active}_stdout_0`), 'utf8')).toBe('in flight');
    expect(await logs.verify(await logs.seal(active))).toBe(true);
  });
  it('never persists arbitrary producer errors as completeness loss reasons', async () => {
    const { logs, directory } = await setup();
    const id = await logs.begin(scope, options);
    const descriptor = await logs.seal(id, ['producer failed with SECRET-ERROR', 'overflow']);
    expect(descriptor.losses).toEqual(['stream-loss', 'overflow']);
    expect(descriptor.complete).toBe(false);
    expect(
      (await readFile(join(directory, scope.runId, id), 'utf8')).includes('SECRET-ERROR'),
    ).toBe(false);
    expect(JSON.stringify(await logs.metadata('owner', scope, id))).not.toContain('SECRET-ERROR');
  });
  it('recovers a seal crash after durable publication without reopening or replacing the object', async () => {
    const { logs, storage, reopen } = await setup();
    const id = await logs.begin(scope, options);
    await logs.append(id, 'stdout', bytes('observed'));
    const original = storage.put.bind(storage);
    const put = vi.spyOn(storage, 'put').mockImplementation(async (runId, key, content) => {
      const uri = await original(runId, key, content);
      if (key === id) throw new Error('crash after manifest publication');
      return uri;
    });
    await expect(logs.seal(id)).rejects.toThrow('crash after');
    await expect(logs.append(id, 'stdout', bytes('late bytes'))).rejects.toThrow();
    const published = await reopen().inspect(scope, id);
    expect(await reopen().verify(published)).toBe(true);
    put.mockRestore();
    expect(await logs.seal(id, ['late conflicting loss'])).toEqual(published);
  });
  it('fails closed on write loss and exposes no descriptor before manifest publication', async () => {
    const { logs, storage, reopen } = await setup();
    const id = await logs.begin(scope, options);
    const put = vi.spyOn(storage, 'put');
    put.mockRejectedValueOnce(new Error('injected write failure'));
    await expect(logs.append(id, 'stdout', bytes('lost'))).rejects.toThrow('injected');
    await expect(reopen().inspect(scope, id)).rejects.toThrow();
    const descriptor = await logs.seal(id);
    expect(descriptor).toMatchObject({ complete: false, losses: ['stream-loss'] });
    expect(await reopen().verify(descriptor)).toBe(false);
    put.mockRestore();
  });
  it('seals empty logs and separates streams with byte-range continuation after restart', async () => {
    const { logs, reopen } = await setup();
    const empty = await logs.seal(await logs.begin(scope, options));
    expect(empty.complete).toBe(true);
    expect(await logs.verify(empty)).toBe(true);
    const id = await logs.begin(scope, options);
    await logs.append(id, 'stdout', bytes('out'));
    await logs.append(id, 'stderr', bytes('error'));
    const descriptor = await logs.seal(id);
    expect(await logs.seal(id)).toEqual(descriptor);
    const restarted = reopen();
    expect(await restarted.verify(descriptor)).toBe(true);
    const first = await restarted.page('owner', scope, id, 'stderr', 0, 2);
    const second = await restarted.page('owner', scope, id, 'stderr', first.nextOffset, 3);
    expect(Buffer.from(first.base64, 'base64').toString()).toBe('er');
    expect(Buffer.from(second.base64, 'base64').toString()).toBe('ror');
    expect([first.eof, second.eof]).toEqual([false, true]);
    expect((await restarted.page('owner', scope, id, 'stdout', 3, 1)).base64).toBe('');
    await expect(restarted.append(id, 'stdout', bytes('replace'))).rejects.toThrow();
  });

  it('rejects invalid ranges and authorizes every metadata/page request without ID disclosure', async () => {
    const { logs, revoke } = await setup();
    const id = await logs.begin(scope, options);
    await logs.seal(id);
    for (const [offset, limit] of [
      [-1, 1],
      [0, 0],
      [0, VERIFICATION_LOG_PAGE_MAX + 1],
      [1, 1],
      [0.5, 1],
    ]) {
      await expect(logs.page('owner', scope, id, 'stdout', offset!, limit!)).rejects.toThrow(
        'invalid log range',
      );
    }
    await expect(logs.metadata('other', scope, id)).rejects.toThrow(
      'verification log is not available',
    );
    await expect(logs.metadata('other', scope, 'missing')).rejects.toThrow(
      'verification log is not available',
    );
    await expect(
      logs.page('owner', { ...scope, groupId: 'other' }, id, 'stdout', 0, 1),
    ).rejects.toThrow();
    await expect(logs.metadata('owner', { ...scope, attemptSeq: 2 }, id)).rejects.toThrow();
    revoke();
    await expect(logs.page('owner', scope, id, 'stdout', 0, 1)).rejects.toThrow();
    await expect(logs.metadata('owner', scope, id)).rejects.toThrow();
  });

  it('redacts secrets across chunks before saving and fails closed when redaction is unsafe', async () => {
    const { logs, directory } = await setup();
    const id = await logs.begin(scope, { secrets: ['secret', 'secret-long'], redactionSafe: true });
    for (const text of ['prefix sec', 'ret-l', 'ong suffix'])
      await logs.append(id, 'stdout', bytes(text));
    const descriptor = await logs.seal(id);
    expect(await logs.verify(descriptor)).toBe(true);
    const page = await logs.page('owner', scope, id, 'stdout', 0, 100);
    expect(Buffer.from(page.base64, 'base64').toString()).toBe('prefix [REDACTED] suffix');
    for (const name of await readdir(join(directory, 'run'))) {
      expect((await readFile(join(directory, 'run', name))).includes(bytes('secret'))).toBe(false);
    }
    const unsafe = await logs.begin(scope, { secrets: [], redactionSafe: false });
    await logs.append(unsafe, 'stdout', bytes('untrusted output'));
    expect(await logs.seal(unsafe)).toMatchObject({
      complete: false,
      losses: ['redaction-unsafe'],
    });
  });

  it('retains a quota-bounded prefix and counts group quotas across invocations/restart', async () => {
    const { logs, reopen } = await setup({ objectQuota: 4, groupQuota: 6 });
    const id = await logs.begin(scope, options);
    await logs.append(id, 'stdout', bytes('12345'));
    const descriptor = await logs.seal(id);
    expect(descriptor).toMatchObject({
      complete: false,
      losses: ['overflow'],
      streams: {
        stdout: { receivedBytes: 5, storedBytes: 4 },
      },
    });
    expect(await logs.verify(descriptor)).toBe(false);
    const restarted = reopen();
    const next = await restarted.begin({ ...scope, invocationId: 'next' }, options);
    await restarted.append(next, 'stderr', bytes('abcd'));
    expect((await restarted.seal(next)).streams.stderr.storedBytes).toBe(2);
  });

  it('detects missing/corrupt bytes and sweep keeps live runs but removes orphan chunks', async () => {
    const { logs, directory, reopen } = await setup();
    const orphan = await logs.begin(scope, options);
    await logs.append(orphan, 'stdout', bytes('orphan'));
    const id = await logs.begin(scope, options);
    await logs.append(id, 'stdout', bytes('evidence'));
    const descriptor = await logs.seal(id);
    const restarted = reopen();
    await restarted.sweep(['run']);
    expect(await restarted.verify(descriptor)).toBe(true);
    expect((await readdir(join(directory, 'run'))).some((name) => name.startsWith(orphan))).toBe(
      false,
    );
    const chunk = join(directory, 'run', `${id}_stdout_0`);
    await writeFile(chunk, bytes('tampered'));
    expect(await restarted.verify(descriptor)).toBe(false);
    await expect(restarted.page('owner', scope, id, 'stdout', 0, 8)).rejects.toThrow();
    await rm(chunk);
    expect(await restarted.verify(descriptor)).toBe(false);
    await restarted.sweep([]);
    expect(await readdir(directory)).toEqual([]);
  });
});
