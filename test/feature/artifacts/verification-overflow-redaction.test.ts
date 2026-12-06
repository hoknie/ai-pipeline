import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { VerificationLogsService } from '../../../src/feature/artifacts/services/verification-logs.ts';
import { VerificationLogStorage } from '../../../src/feature/artifacts/repositories/verification-log-storage.ts';
import { verificationOutput } from '../../../src/feature/runs/services/effects/verification-execution/output.ts';

const directories: string[] = [];
afterEach(async () => {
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

it('never persists overlapping secret tails across producer chunks', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aip-overlap-redaction-'));
  directories.push(directory);
  const dependencies = { storage: new VerificationLogStorage(directory), authorize: () => true };
  const logs = new VerificationLogsService(dependencies);
  const id = await logs.begin(scope, { secrets: ['abc', 'cPRIVATE'], redactionSafe: true });
  for (const chunk of ['safe ab', 'cPRI', 'VATE!'])
    await logs.append(id, 'stdout', Buffer.from(chunk));
  await logs.seal(id);
  const page = await new VerificationLogsService(dependencies).page(
    'reader',
    scope,
    id,
    'stdout',
    0,
    100,
  );
  expect(Buffer.from(page.base64, 'base64').toString()).toBe('safe [REDACTED]!');
  for (const file of await readdir(join(directory, scope.runId)))
    expect(
      (await readFile(join(directory, scope.runId, file))).includes(Buffer.from('PRIVATE')),
    ).toBe(false);
});

it.each(['stdout', 'stderr'] as const)(
  'never publishes a secret prefix cut by the hard limit in %s, including after restart',
  async (stream) => {
    const directory = await mkdtemp(join(tmpdir(), 'aip-overflow-redaction-'));
    directories.push(directory);
    const dependencies = { storage: new VerificationLogStorage(directory), authorize: () => true };
    const logs = new VerificationLogsService(dependencies);
    const id = await logs.begin(scope, { secrets: ['credential-秘密-token'], redactionSafe: true });
    // Cut inside a multibyte secret after a prefix that spans producer callbacks.
    const safe = Buffer.from('public: ');
    const secret = Buffer.from('credential-秘密-token');
    const limit = safe.length + Buffer.byteLength('credential-') + 1;
    const interrupt = vi.fn();
    const output = verificationOutput(logs, id, limit, interrupt);
    await output.append(stream, Buffer.concat([safe, secret.subarray(0, 4)]));
    await output.append(stream, secret.subarray(4));
    await output.append(stream, Buffer.from('ignored late bytes'));
    expect(interrupt).toHaveBeenCalledExactlyOnceWith('overflow');
    const descriptor = await logs.seal(id, [...output.losses]);
    expect(descriptor).toMatchObject({ complete: false, losses: ['overflow'] });
    const restarted = new VerificationLogsService(dependencies);
    const page = await restarted.page('reader', scope, id, stream, 0, 1024);
    expect(Buffer.from(page.base64, 'base64').toString()).toBe('public: [REDACTED]');
    expect(page).toMatchObject({ complete: false, losses: ['overflow'], eof: true });
    for (const file of await readdir(join(directory, scope.runId))) {
      const bytes = await readFile(join(directory, scope.runId, file));
      expect(bytes.includes(Buffer.from('credential'))).toBe(false);
      expect(bytes.includes(secret)).toBe(false);
    }
  },
);

it.each([{ losses: [] }, { losses: ['stream-loss'] }])(
  'redacts unresolved secret prefixes on seal with losses $losses',
  async ({ losses }) => {
    const directory = await mkdtemp(join(tmpdir(), 'aip-seal-redaction-'));
    directories.push(directory);
    const logs = new VerificationLogsService({
      storage: new VerificationLogStorage(directory),
      authorize: () => true,
    });
    const id = await logs.begin(scope, { secrets: ['secret'], redactionSafe: true });
    await logs.append(id, 'stdout', Buffer.from('safe sec'));
    await logs.seal(id, losses);
    const page = await logs.page('reader', scope, id, 'stdout', 0, 1024);
    expect(Buffer.from(page.base64, 'base64').toString()).toBe('safe [REDACTED]');
  },
);
