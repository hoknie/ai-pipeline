import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RunEngine } from '../../../../src/feature/runs/services/engine.ts';
import { RunStates } from '../../../../src/feature/runs/services/states.ts';
import { RunVerificationService } from '../../../../src/feature/runs/services/verification/service.ts';
import { VerificationLogsService } from '../../../../src/feature/artifacts/services/verification-logs.ts';
import { VerificationLogStorage } from '../../../../src/feature/artifacts/repositories/verification-log-storage.ts';
import type { VerificationInputOptions } from '../../../../src/feature/runs/services/effects/verification-inputs/index.ts';
import { copyTemplateRepo } from '../../../fixtures/template-repo.ts';
import { temporaryStorage } from '../../storage.ts';
import { observation } from './helpers.ts';
import { worktreePath } from '../../../../src/feature/runs/services/effects/worktrees.ts';

export async function serviceHarness() {
  const directory = await mkdtemp(join(tmpdir(), 'aip-verification-service-'));
  const { state, attempt } = observation();
  state.run.repository = join(directory, 'repo');
  const worktree = worktreePath(state, state.groups[0]!);
  copyTemplateRepo(worktree, '', { 'source.ts': 'source', 'package-lock.json': '{}' });
  const executable = join(directory, 'tool');
  await writeFile(executable, 'fake executable');
  const options: VerificationInputOptions = {
    worktree,
    argv: ['npm', 'test'],
    cwd: '.',
    invocationApproved: true,
    environment: {},
    configuration: {},
    checkCatalogRevision: 'plan-1',
    planRevision: 'plan-1',
    toolchain: {
      schemaVersion: 1,
      resolvedExecutable: executable,
      version: 'fake-1',
      digest: 'fake',
    },
    dependenciesComplete: true,
    externalInputs: {},
    provenIgnoredOutputs: [],
    isolation: 'exclusive',
    key: { version: 'key-1', bytes: new Uint8Array(32).fill(42) },
  };
  const store = temporaryStorage();
  const states = new RunStates({ ...store, now: () => 1600 });
  states.add(state);
  let service: RunVerificationService;
  let held = false;
  const publish = { runSaved() {}, waitsChanged() {} };
  const engine = new RunEngine({
    states,
    now: () => 1600,
    wakeMarginMs: 0,
    queue: { runChanged() {}, wakeMoments: () => [] } as never,
    observe: { request() {} } as never,
    notify: { runChanged() {} },
    publish: publish as never,
    network: () => ({ up: true }) as never,
    verification: { prepare: (s, e) => service.prepare(s, e) },
  });
  engine.attach({ perform: async () => {}, busy: () => false, stopAll: async () => {} });
  const logRoot = join(directory, 'logs');
  const logs = new VerificationLogsService({
    storage: new VerificationLogStorage(logRoot),
    authorize: () => true,
  });
  const inputs = {
    acquire: async () => {
      held = true;
      return {
        options: () => options,
        release: () => {
          held = false;
        },
      };
    },
  };
  service = new RunVerificationService({
    engine,
    states,
    logs,
    now: () => 1600,
    inputs,
  });
  const request = {
    runId: state.run.id,
    groupId: 'group-1',
    attemptSeq: attempt.seq,
    generation: attempt.generation,
    checkId: 'gate',
    invocationId: 'invocation-1',
    eventId: 'start-1',
  };
  const facts = {
    eventId: 'exit-1',
    endedAt: 1700,
    exitCode: 0,
    signal: null,
    timedOut: false,
    cancelled: false,
  };
  return {
    directory,
    logRoot,
    options,
    store,
    state,
    attempt,
    states,
    engine,
    inputs,
    publish,
    logs,
    service,
    request,
    facts,
    held: () => held,
    begin: () => service.begin(request, options, { secrets: [], redactionSafe: true }),
    async close() {
      engine.halt();
      await engine.drain();
      store.database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
