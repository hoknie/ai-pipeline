import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createApplication, type Application } from '../../../src/app/application.ts';
import type { VerificationLogPage } from '../../../src/feature/runs/types/index.ts';
import type { GroupView } from '../../../src/presentation/ipc/contract/index.ts';
import { observation } from '../runs/verification/helpers.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'aip-log-history-'));
  const config = join(root, 'config', 'aip');
  mkdirSync(config, { recursive: true });
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(
    join(config, 'settings.yaml'),
    'server: { enabled: true, public_url: "https://aip.example.test" }\n',
  );
  const policyPath = join(config, 'access.yaml');
  const policy = `rules:
  - id: visible
    effect: allow
    actions: [project.read, run.read]
  - id: confidential-denied
    effect: deny
    actions: [run.read]
    resource: { tags: [confidential] }
`;
  writeFileSync(policyPath, policy);
  let now = 10000;
  const app: Application = createApplication({
    stateDirectory: join(root, 'state'),
    entry: [process.execPath, 'unused.ts'],
    log: () => undefined,
    now: () => now,
    environment: { XDG_CONFIG_HOME: join(root, 'config'), XDG_STATE_HOME: join(root, 'xdg') },
  });
  cleanups.push(async () => {
    await app.stop();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    app,
    policyPath,
    policy,
    advance: () => {
      now += 100000;
    },
  };
}

it('opens a protected log using only history links and applies tag-name revocation on page two', async () => {
  const { app } = setup();
  const user = app.services.identity.users.ensure('reader@example.test', null, false);
  const { state, attempt, start, completion } = observation();
  const tag = app.services.tags.create({ repository: state.run.repository, name: 'confidential' });
  const scope = {
    runId: start.runId,
    groupId: start.groupId,
    stepId: start.stepId,
    unitId: start.unitId,
    attemptSeq: start.attemptSeq,
    generation: start.generation,
    invocationId: start.provenance.invocationId,
  };
  const logRef = await app.services.verificationLogs.begin(scope, {
    secrets: [],
    redactionSafe: true,
  });
  await app.services.verificationLogs.append(logRef, 'stdout', Buffer.from('abcdef'));
  await app.services.verificationLogs.seal(logRef);
  state.verificationReceipts = [
    { ...start, logRef, completion: { ...completion, logRef }, status: 'passed' },
  ];
  attempt.report = {
    verdict: 'done',
    summary: 'done',
    feedback: null,
    implementation: { files: [], resolutions: [], checks: [{ receiptId: start.id }] },
  };
  app.services.runs.states.write(state);
  // A reader discovers the exact scope from IPC history, not from the producer's scope above.
  const history = (await app.handle(
    { method: 'group', params: { runId: state.run.id, group: start.groupId, tailLines: 0 } },
    user.id,
  )) as GroupView;
  const link = history.attempts[0]!.resolvedChecks![0]!.log;
  expect(await app.handle({ method: 'verification_log', params: link }, user.id)).toMatchObject({
    logRef,
  });
  const first = (await app.handle(
    { method: 'verification_log_page', params: { ...link, stream: 'stdout', offset: 0, limit: 3 } },
    user.id,
  )) as VerificationLogPage;
  expect(Buffer.from(first.base64, 'base64').toString()).toBe('abc');
  const live = app.services.runs.states.get(state.run.id);
  transition(live, { kind: 'tags_set', tags: [tag.id] }, 10001);
  app.services.runs.states.write(live);
  await expect(
    app.handle(
      {
        method: 'verification_log_page',
        params: { ...link, stream: 'stdout', offset: first.nextOffset, limit: 3 },
      },
      user.id,
    ),
  ).rejects.toThrow('verification log is not available');
  await expect(app.handle({ method: 'verification_log', params: link }, user.id)).rejects.toThrow(
    'verification log is not available',
  );
});
