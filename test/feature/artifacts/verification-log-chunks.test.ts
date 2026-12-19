import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { VerificationLogsService } from '../../../src/feature/artifacts/services/verification-logs.ts';
import { VerificationLogStorage } from '../../../src/feature/artifacts/repositories/verification-log-storage.ts';
import { VERIFICATION_LOG_PAGE_MAX as pageSize } from '../../../src/feature/runs/types/index.ts';

// Keep real file I/O for byte counts and quotas. The seal recovery tests in
// verification-logs.test.ts exercise durability with the real fsync.
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  fsyncSync: vi.fn(),
}));

const directories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
const scope = {
  runId: 'run',
  groupId: 'group',
  stepId: 'step',
  unitId: 'unit',
  attemptSeq: 1,
  generation: 1,
  invocationId: 'invocation',
};
async function setup(quotas = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'aip-log-chunks-'));
  directories.push(directory);
  const storage = new VerificationLogStorage(directory);
  const logs = new VerificationLogsService({ storage, authorize: () => true, ...quotas });
  return { storage, logs };
}

it('bounds range reads in addition to whole-log integrity checks, including EOF', async () => {
  const { storage, logs } = await setup();
  const id = await logs.begin(scope, { secrets: [], redactionSafe: true });
  // Shift the pattern at each page boundary so a wrong offset changes the bytes.
  const input = Buffer.alloc(8 * pageSize, 'abcdefghijk');
  await logs.append(id, 'stdout', input);
  const descriptor = await logs.seal(id);
  expect(descriptor.complete).toBe(true);
  const get = storage.get.bind(storage);
  let readBytes = 0;
  const reads = vi.spyOn(storage, 'get').mockImplementation(async (uri, durable) => {
    const bytes = await get(uri, durable);
    if (uri !== storage.uri('run', id)) readBytes += bytes?.length ?? 0;
    return bytes;
  });
  for (const offset of [0, 1, pageSize + 17, input.length - pageSize]) {
    readBytes = 0;
    const page = await logs.page('reader', scope, id, 'stdout', offset, pageSize);
    expect(
      Buffer.from(page.base64, 'base64').equals(input.subarray(offset, offset + pageSize)),
    ).toBe(true);
    expect(readBytes).toBeLessThanOrEqual(input.length + 2 * pageSize);
  }
  readBytes = 0;
  reads.mockClear();
  expect(await logs.page('reader', scope, id, 'stdout', input.length, pageSize)).toMatchObject({
    eof: true,
    base64: '',
  });
  expect(readBytes).toBe(input.length);
  expect(reads).toHaveBeenCalledTimes(10);
});

it.each([
  { quotas: { chunkQuota: 2 }, retained: 2 * pageSize },
  { quotas: { objectQuota: pageSize + 7 }, retained: pageSize + 7 },
])('honors quotas mid-append and records explicit loss: $quotas', async ({ quotas, retained }) => {
  const { storage, logs } = await setup(quotas);
  const put = vi.spyOn(storage, 'put');
  // Redaction expansion also must not produce oversized stored chunks.
  const id = await logs.begin(scope, { secrets: ['x'], redactionSafe: true });
  await logs.append(id, 'stdout', Buffer.alloc(3 * pageSize, 'x'));
  const descriptor = await logs.seal(id);
  expect(descriptor).toMatchObject({
    complete: false,
    losses: ['overflow'],
    streams: {
      stdout: { receivedBytes: 3 * pageSize, storedBytes: retained },
    },
  });
  const chunks = put.mock.calls.filter(([, key]) => key !== id);
  expect(chunks).toHaveLength(2);
  expect(chunks.every(([, , bytes]) => bytes.length <= pageSize)).toBe(true);
});
