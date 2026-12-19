import { execFile } from 'node:child_process';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, it, vi } from 'vitest';
import { startDaemon } from '../../src/app/index.ts';
import {
  freshPending,
  planSourceRef,
  singleUnitScope,
  type ObservationsView,
  type OperatorAcknowledgment,
  type RunState,
  type VerificationLogPage,
} from '../../src/feature/runs/types/index.ts';
import type { VerificationLogManifest } from '../../src/feature/artifacts/repositories/verification-log-manifest.ts';
import { createHostServer } from '../../src/presentation/mcp/host.ts';
import type { Send } from '../../src/presentation/mcp/tools.ts';
import { operatorControls, worktreePath } from '../../src/feature/runs/services/index.ts';
import { verificationLogScope } from '../../src/feature/runs/services/verification/context.ts';
import type { ParamsOf } from '../../src/presentation/ipc/contract/index.ts';
import { atReview, finding, review } from '../feature/runs/review/helpers.ts';
import { harness, startRun, until, type Harness } from './harness.ts';
import { agentCalls, policy } from './implementation-continuation-helpers.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation, managedConfig, value, worker } from './managed-checks-helpers.ts';
import { cliEntry } from './progress-clients.ts';

const runtime = { startDaemon, entry: [process.execPath, cliEntry], cliState: true };
// Neither the CLI nor the fake agents may use a remote server inherited from the caller.
const localEnvironment = { AIP_SERVER: undefined, AIP_TOKEN: undefined };
const clientNames = ['CLI', 'host MCP'] as const;
type ClientName = (typeof clientNames)[number];
type OperatorRequest = ParamsOf<'run_operator'>;
type Scope = Pick<OperatorRequest, 'runId' | 'group' | 'step'>;
type Intent<T = OperatorRequest> = T extends OperatorRequest
  ? Omit<T, keyof Scope | 'expectedRevision' | 'key'>
  : never;

class ClientRefusal extends Error {}

type Clients = Awaited<ReturnType<typeof links>>;

async function links(h: Harness) {
  const server = createHostServer({ send: h.call as Send, cwd: h.repo });
  const client = new Client({ name: 'operator-evidence', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  return {
    async close() {
      await client.close();
      await server.close();
    },
    async cli(args: string[]) {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [cliEntry, '--no-color', ...args, '--json'],
        {
          cwd: h.repo,
          env: h.environment,
          timeout: 10_000,
        },
      ).catch((error: unknown) => {
        const { code, stdout, stderr } = error as {
          code?: unknown;
          stdout?: string;
          stderr?: string;
        };
        // The CLI may also print warnings here. Only its failure line is a refusal;
        // parse errors, timeouts, signals and partial successes are not retries.
        const refusal = stderr?.match(/^aip: (?!warning: )(.+)$/m)?.[1];
        if (code === 1 && stdout?.trim() === '' && refusal) throw new ClientRefusal(refusal);
        throw error;
      });
      return JSON.parse(stdout);
    },
    async mcp(name: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name, arguments: args });
      const text = (result.content as { type: string; text?: string }[]).find(
        (part) => part.type === 'text',
      )?.text;
      const block = text && /```json\n([\s\S]*)\n```$/.exec(text);
      if (result.isError && text) throw new ClientRefusal(text);
      if (!block) throw new Error(`Expected a JSON response from ${name}: ${text}`);
      return JSON.parse(block[1]!);
    },
  };
}

async function closeFixture(
  h: Harness,
  host?: Clients,
  agent?: Awaited<ReturnType<typeof worker>>,
) {
  try {
    await Promise.all([host?.close(), agent?.close()]);
  } finally {
    await h.close();
  }
}

async function fullStream(h: Harness, request: ParamsOf<'run_check_output'>) {
  const bytes: Buffer[] = [];
  for (let offset = 0; ;) {
    const page = (await h.call('run_check_output', { ...request, offset })) as VerificationLogPage;
    bytes.push(Buffer.from(page.base64, 'base64'));
    expect(page.offset).toBe(offset);
    if (page.eof) return { output: Buffer.concat(bytes).toString('utf8'), eof: page.nextOffset };
    expect(page.nextOffset).toBeGreaterThan(offset);
    offset = page.nextOffset;
  }
}

function sendOperator(
  clients: Clients,
  client: ClientName,
  request: OperatorRequest,
): Promise<OperatorAcknowledgment> {
  if (client === 'host MCP') return clients.mcp('swarm_run_operator', { request });
  const args = [
    'run',
    'operator',
    request.runId,
    request.action,
    '--group',
    request.group,
    '--step',
    request.step,
    '--expected-revision',
    String(request.expectedRevision),
    '--key',
    request.key,
  ];
  if (request.action === 'rerun')
    args.push('--previous-receipt', request.previousReceipt, '--reason', request.reason);
  if (request.action === 'strategy')
    args.push('--parent-revision', request.parentRevision, '--reason', request.reason);
  return clients.cli(args);
}

const stale = /operator revision is stale/;

function operatorClient(h: Harness, clients: Clients, client: ClientName, state: RunState) {
  const scope: Scope = { runId: state.run.id, group: state.groups[0]!.slug, step: 'code' };
  const send = (request: OperatorRequest) => sendOperator(clients, client, request);
  let key = 0;

  // Runtime observations can advance the revision while the fake implementation is gated.
  // Retry only a definite CAS rejection, with a fresh intent key, never a failed transport.
  async function atLatest<T>(intent: Intent, submit: (request: OperatorRequest) => Promise<T>) {
    let result!: T;
    await until(`${client} ${intent.action} at current revision`, async () => {
      const request = {
        ...scope,
        ...intent,
        expectedRevision: state.revision!,
        key: `${intent.action}-${++key}`,
      };
      try {
        result = await submit(request);
        return true;
      } catch (error) {
        if (!(error instanceof ClientRefusal && stale.test(error.message))) throw error;
        return false;
      }
    });
    return result;
  }

  return {
    actions: () => operatorControls(state, scope.group, scope.step, Date.now()).actions,
    commit: (intent: Intent) =>
      atLatest(intent, async (request) => {
        const ack = await send(request);
        expect(ack).toMatchObject({
          ...scope,
          action: request.action,
          revision: request.expectedRevision + 1,
          ...(request.action === 'rerun' ? { receiptId: expect.any(String) } : {}),
        });
        return { request, ack };
      }),
    refuse: (intent: Intent, message: RegExp, useStaleRevision = false) =>
      atLatest(intent, async (request) => {
        const { states } = h.running.application.services.runs;
        // Check operator-owned fields and its durable ledger even if independent
        // usage/naming telemetry advances the revision before the subprocess exits.
        const effects = () => ({
          hold: state.run.hold,
          operatorPaused: state.operatorPaused,
          receipts: state.verificationReceipts,
          groups: state.groups.map(({ status, reason, pending, unitPlan, attempts }) => ({
            status,
            reason,
            pending,
            unitPlan,
            attempts: attempts.map(({ seq, stepId, status, reason }) => ({
              seq,
              stepId,
              status,
              reason,
            })),
          })),
        });
        const before = structuredClone(effects());
        try {
          await send({
            ...request,
            expectedRevision: request.expectedRevision - Number(useStaleRevision),
          });
        } catch (error) {
          if (!(error instanceof ClientRefusal) || (!useStaleRevision && stale.test(error.message)))
            throw error;
          expect(error.message).toMatch(message);
          expect(effects()).toEqual(before);
          expect(states.operatorReplay(request.runId, 'local', request.key)).toBeUndefined();
          return;
        }
        throw new Error(`${client} accepted a forbidden ${request.action}`);
      }),
    replay: (request: OperatorRequest) =>
      sendOperator(clients, client === 'CLI' ? 'host MCP' : 'CLI', request),
  };
}

it('reads one saved receipt through IPC, CLI and host MCP without another execution', async () => {
  // A stable wall clock makes independent elapsed/budget projections comparable.
  const fixture = await executionFixture(undefined, null, {
    now: () => 1_000_000,
    environment: localEnvironment,
    runtime,
    output: {
      stdout: `stdout: caf${'x'.repeat(8180)}é\nsecond page\n`,
      stderr: 'failure detail\n',
    },
  });
  const { h } = fixture;
  let adapter: Awaited<ReturnType<typeof links>> | undefined;
  let agent: Awaited<ReturnType<typeof worker>> | undefined;
  try {
    const { state, group, attempt, token } = await heldImplementation(h, 1, true);
    agent = await worker(h, token);
    const { receiptId } = value<{ receiptId: string }>(
      await agent.call('request', {
        checkId: 'gate',
        singleUnit: singleUnitScope(state, group, attempt),
      }),
    );
    await fixture.finish(0, 0);
    await until(
      'sealed fake check',
      () => state.verificationReceipts?.[0]?.status === 'passed' && fixture.releases === 1,
    );
    const params = { runId: state.run.id, group: group.slug, step: 'code', attempt: attempt.seq };
    const { runId, ...mcpParams } = params;
    let clients = (adapter = await links(h));
    const flagsFor = (seq: number) => [
      '--group',
      params.group,
      '--step',
      params.step,
      '--attempt',
      String(seq),
    ];
    const flags = flagsFor(params.attempt);
    const read = (scope: Scope & { attempt?: number }) =>
      h.call('run_observations', scope) as Promise<ObservationsView>;
    const readHost = () => clients.mcp('swarm_run_observations', { run_id: runId, ...mcpParams });
    async function stableRead<T>(operation: () => Promise<T>) {
      let result!: T;
      await until('observations at a common revision', async () => {
        const revision = state.revision;
        result = await operation();
        return state.revision === revision;
      });
      return result;
    }
    // A fingerprint needs an exclusive input lease. Compare clients at the
    // same run revision without making their reads compete for that lease.
    const readAll = () =>
      stableRead(async () => {
        const ipc = await read(params);
        const cli = await clients.cli(['observations', runId, ...flags]);
        const mcp = await readHost();
        return { ipc, cli, mcp };
      });
    async function matchingView(
      freshness: 'fresh' | 'stale' | 'unknown',
      log: 'available' | 'unavailable',
    ) {
      const { ipc, cli, mcp } = await readAll();
      expect(cli, 'CLI observations').toEqual(ipc);
      expect(mcp, 'host MCP observations').toEqual(ipc);
      expect(ipc.managed?.checks).toMatchObject([
        { id: receiptId, outcome: 'passed', freshness, log, rerunnable: false },
      ]);
      return ipc;
    }
    const view = await matchingView('fresh', 'available');
    expect(view.attempt).toBe(attempt.seq);
    expect(view.managed).toMatchObject({
      currentUnitId: 'one',
      historical: true,
      actions: [],
    });
    expect(view.managed?.liveDiff).toBeUndefined();
    expect(view.managed?.time.activeMs).toBeNull(); // Open process is not a completed measurement.

    // A concurrent reader has the same outcome and protected log, but cannot
    // attest freshness until the input lease becomes available again.
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const acquire = fixture.inputs.acquire.bind(fixture.inputs);
    const hold = vi.spyOn(fixture.inputs, 'acquire').mockImplementationOnce(async (...args) => {
      const lease = await acquire(...args);
      entered.resolve();
      await resume.promise;
      return lease;
    });
    const firstRead = read(params);
    try {
      await Promise.race([
        entered.promise,
        firstRead.then(() => {
          throw new Error('input lease was not acquired');
        }),
      ]);
      expect(await readHost()).toMatchObject({
        managed: {
          checks: [{ id: receiptId, outcome: 'passed', freshness: 'unknown', log: 'available' }],
        },
      });
    } finally {
      resume.resolve();
      hold.mockRestore();
      await firstRead;
    }
    expect((await firstRead).managed?.checks[0]?.freshness).toBe('fresh');

    // A nonexistent explicit attempt must not silently resolve to the latest one.
    const absent = attempt.seq + 1;
    for (const result of await Promise.allSettled([
      clients.cli(['observations', runId, ...flagsFor(absent)]),
      clients.mcp('swarm_run_observations', { run_id: runId, ...mcpParams, attempt: absent }),
    ])) {
      expect(result.status).toBe('rejected');
      if (result.status === 'rejected') {
        expect(result.reason).toBeInstanceOf(ClientRefusal);
        expect(result.reason.message).toContain('observation scope not found');
      }
    }
    const current = await stableRead(() =>
      read({
        runId,
        group: params.group,
        step: params.step,
      }),
    );
    expect(current.managed?.checks[0]).toMatchObject({ id: receiptId, rerunnable: true });

    const limit = Buffer.byteLength(fixture.stdout.split('é')[0]!) + 1;
    const page = { ...params, receiptId, offset: 0, limit, stream: 'stdout' as const };
    const cliPage = (offset: number) =>
      clients.cli([
        'run',
        'check-output',
        runId,
        receiptId,
        ...flags,
        '--stream',
        'stdout',
        '--offset',
        String(offset),
        '--limit',
        String(limit),
      ]);
    const hostPage = (offset: number) =>
      clients.mcp('swarm_run_check_output', {
        run_id: runId,
        ...mcpParams,
        receiptId,
        stream: 'stdout',
        offset,
        limit,
      });
    const ipcPage = (offset: number) =>
      h.call('run_check_output', { ...page, offset }) as Promise<VerificationLogPage>;
    const first = await ipcPage(0);
    expect(first).toMatchObject({ nextOffset: limit, eof: false });
    expect(await cliPage(0)).toEqual(first);
    expect(await hostPage(0)).toEqual(first);
    const next = await ipcPage(first.nextOffset);
    expect(next).toMatchObject({ nextOffset: Buffer.byteLength(fixture.stdout), eof: true });
    expect(await cliPage(first.nextOffset)).toEqual(next);
    expect(await hostPage(first.nextOffset)).toEqual(next);
    // A fresh host MCP connection can resume at the returned byte offset or
    // replay page one. The cursor is a coordinate, not a server-side session.
    await clients.close();
    clients = adapter = await links(h);
    expect(await hostPage(first.nextOffset)).toEqual(next);
    expect(await hostPage(0)).toEqual(first);
    expect(await cliPage(0)).toEqual(first);
    expect(Buffer.concat([first, next].map((part) => Buffer.from(part.base64, 'base64')))).toEqual(
      Buffer.from(fixture.stdout),
    );
    expect(fixture.starts).toBe(1);
    for (const stream of ['stdout', 'stderr'] as const) {
      const full = await fullStream(h, { ...page, stream });
      expect(full.output).toBe(fixture[stream]);
      expect(await h.call('run_check_output', { ...page, stream, offset: full.eof })).toMatchObject(
        { eof: true, base64: '', nextOffset: full.eof },
      );
      await expect(
        h.call('run_check_output', { ...page, stream, offset: full.eof + 1 }),
      ).rejects.toThrow(/invalid log range/);
    }
    for (const foreign of [
      { step: 'review' },
      { group: 'foreign' },
      { attempt: attempt.seq + 1 },
      { receiptId: 'foreign' },
    ])
      await expect(h.call('run_check_output', { ...page, ...foreign })).rejects.toThrow(
        /log is not available/,
      );

    writeFileSync(join(worktreePath(state, group), 'new-input.ts'), '// input changed\n');
    await matchingView('stale', 'available');
    const logRef = state.verificationReceipts![0]!.logRef;
    const manifest = JSON.parse(
      readFileSync(join(h.state, 'verification-logs', runId, logRef), 'utf8'),
    ) as VerificationLogManifest;
    unlinkSync(new URL(manifest.chunks.stdout[0]!.uri));
    await matchingView('unknown', 'unavailable');
    await expect(h.call('run_check_output', page)).rejects.toThrow(/log is not available/);
    expect(fixture.starts).toBe(1);
  } finally {
    await closeFixture(h, adapter, agent);
  }
}, 30_000);

it('P9-16: reads 1/2/4/5 fresh target receipts under one group guard without another execution', async () => {
  const checks = ['test-one', 'test-two', 'test-three', 'test-four', 'test-five'].map((id) => ({
    id,
    command: `npm run ${id}`,
  }));
  const config = managedConfig
    .replace(
      'allow_commands: [npm run check]',
      `allow_commands: [npm run check, ${checks.map((check) => check.command).join(', ')}]`,
    )
    .replace(
      'argv: [npm, run, check], cwd: . }',
      [
        'argv: [npm, run, check], cwd: . }',
        ...checks.map(
          ({ id, command }) =>
            `{ id: ${id}, command: ${command}, scope: target, source: fixture, revision: v1, argv: [npm, run, ${id}], cwd: . }`,
        ),
      ].join(', '),
    );
  const fixture = await executionFixture(config, null, {
    now: () => 1_000_000,
    environment: localEnvironment,
  });
  const { h } = fixture;
  let agent: Awaited<ReturnType<typeof worker>> | undefined;
  try {
    const { state, group, attempt, token } = await heldImplementation(h, 1, true);
    agent = await worker(h, token);
    const singleUnit = singleUnitScope(state, group, attempt);
    const logs = h.running.application.services.verificationLogs;
    const metadata = logs.metadata.bind(logs);
    // Make descriptor reads equally ready so self-contention cannot hide behind I/O timing.
    const descriptors = new Map<string, Awaited<ReturnType<typeof metadata>>>();
    const lookup = vi
      .spyOn(logs, 'metadata')
      .mockImplementation(
        async (...args) => descriptors.get(JSON.stringify(args)) ?? metadata(...args),
      );
    const completed: { id: string; checkId: string }[] = [];
    const params = { runId: state.run.id, group: group.slug, step: 'code', attempt: attempt.seq };
    try {
      for (const [index, { id: checkId }] of checks.entries()) {
        const { receiptId } = value<{ receiptId: string }>(
          await agent.call('request', { checkId, singleUnit }),
        );
        completed.unshift({ id: receiptId, checkId });
        await fixture.finish(index, 0);
        await until(
          `${checkId} sealed and released`,
          () =>
            state.verificationReceipts?.[index]?.status === 'passed' &&
            fixture.releases === index + 1,
        );
        const receipt = state.verificationReceipts![index]!;
        const args = ['local', verificationLogScope(receipt), receipt.logRef] as const;
        descriptors.set(JSON.stringify(args), await metadata(...args));
        if (completed.length === 3) continue;
        let view!: ObservationsView;
        await until(`${completed.length} receipts at a stable revision`, async () => {
          const revision = state.revision;
          view = (await h.call('run_observations', params)) as ObservationsView;
          return state.revision === revision;
        });
        expect(view.managed?.checks).toMatchObject(
          completed.map((check) => ({
            ...check,
            scope: 'target',
            outcome: 'passed',
            freshness: 'fresh',
            log: 'available',
          })),
        );
        expect(fixture.starts).toBe(completed.length);
      }
    } finally {
      lookup.mockRestore();
    }
  } finally {
    await closeFixture(h, undefined, agent);
  }
}, 30_000);

it.each(clientNames)(
  '%s commits rerun, pause, continue and scoped cancel through the daemon',
  async (client) => {
    const fixture = await executionFixture(undefined, null, {
      runtime,
      environment: localEnvironment,
      // Hold periodic writer accounting steady so the CLI subprocess can submit
      // the advertised revision. Deliberate stale requests are tested below.
      now: () => 1_000_000,
    });
    const { h } = fixture;
    let adapter: Awaited<ReturnType<typeof links>> | undefined;
    let agent: Awaited<ReturnType<typeof worker>> | undefined;
    try {
      const { state, group, attempt, token } = await heldImplementation(h, 2, true);
      const other = state.groups[1]!;
      adapter = await links(h);
      const operator = operatorClient(h, adapter, client, state);
      agent = await worker(h, token);
      const { receiptId } = value<{ receiptId: string }>(
        await agent.call('request', {
          checkId: 'gate',
          singleUnit: singleUnitScope(state, group, attempt),
        }),
      );
      await fixture.finish(0, 1);
      await until(
        'terminal check and released executor',
        () => state.verificationReceipts?.[0]?.status === 'failed' && fixture.releases === 1,
      );

      const reason = 'Confirm the failed check without changing inputs';
      await operator.refuse(
        { action: 'rerun', previousReceipt: 'foreign-receipt', reason },
        /current terminal receipt/,
      );
      expect(fixture.starts).toBe(1);
      const rerun = await operator.commit({ action: 'rerun', previousReceipt: receiptId, reason });
      expect(rerun.ack.receiptId).not.toBe(receiptId);
      await fixture.finish(1, 0);
      await until(
        'successful rerun and released executor',
        () => state.verificationReceipts?.[1]?.status === 'passed' && fixture.releases === 2,
      );
      expect(await operator.replay(rerun.request)).toEqual(rerun.ack);
      expect(state.verificationReceipts).toHaveLength(2);
      expect(state.verificationReceipts![1]).toMatchObject({
        id: rerun.ack.receiptId,
        managed: { rerun: { previousId: receiptId, reason } },
      });
      expect(fixture.starts).toBe(2);

      const pause = await operator.commit({ action: 'pause' });
      expect(state.run.hold).toBe('paused');
      expect(state.operatorPaused).toBe(true);
      const { engine } = h.running.application.services.runs;
      // On hosts where the fake's CLI exit arrives without tree proof, deliver the
      // delayed proof through the production machine event, not the operator path.
      for (const one of state.groups) {
        const admission = one.singleUnit!.admissions.at(-1)!;
        await until(
          'paused fake writer CLI exit',
          () => !!admission.pendingExit || admission.exited,
        );
        await engine.serial(async () => {
          if (admission.exited) return;
          const scope = singleUnitScope(state, one, one.attempts.at(-1)!)!;
          await engine.apply(state, {
            kind: 'unit_writer_exited',
            scope,
            elapsedMs: admission.elapsedMs,
            outside: { outsideChanges: [], outsideChangesUnknown: false },
          });
        });
      }
      await until('physical pause barrier', () => operator.actions().includes('continue'));
      await operator.refuse({ action: 'continue' }, stale, true);
      await operator.commit({ action: 'continue' });
      expect(state.run.hold).toBeNull();
      expect(await operator.replay(pause.request)).toEqual(pause.ack);
      expect(state.run.hold).toBeNull();

      await operator.commit({ action: 'cancel' });
      expect(group.status).toBe('cancelled');
      expect(other.status).not.toBe('cancelled');
      expect(fixture.starts).toBe(2);
    } finally {
      await closeFixture(h, adapter, agent);
    }
  },
  45_000,
);

it.each(clientNames)(
  '%s refuses a stale strategy parent and starts one recovery planner for the accepted parent',
  async (client) => {
    const config = managedConfig.replace(
      'name: Planner,',
      'name: Planner, permissions: read, runtime: claude, model: sonnet,',
    );
    const h = await harness(`${config}  delivery: { keep: true }\n`, localEnvironment, {}, runtime);
    let adapter: Awaited<ReturnType<typeof links>> | undefined;
    try {
      h.script({
        plan: [{}, { initBeforeWait: true, waitFor: h.gate('recovery-planner'), noReport: true }],
        code: [{ exitCode: 1, noReport: true }],
      });
      const { runId } = await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        task: 'Change the implementation strategy',
      });
      await h.waitFor(runId, (view) => view.groups[0]?.status === 'failed');
      const { states, engine } = h.running.application.services.runs;
      const state = states.get(runId);
      const group = state.groups[0]!;
      const accepted = 'accepted-plan';
      const sourceRef = planSourceRef(runId, group.slug);
      const previousReview = atReview();
      const open = finding();
      review(previousReview, [open]);
      // Stage the same writer-free, reviewed failure as the strategy unit fixture.
      // Only the incoming operator request can queue the real recovery planner.
      await engine.serial(async () => {
        const historicalReview = previousReview.groups[0]!.attempts.at(-1)!;
        group.attempts.push({ ...historicalReview, seq: group.attempts.at(-1)!.seq + 1 });
        group.pending = freshPending(1);
        group.rejections = previousReview.groups[0]!.rejections;
        state.run.unitPlan = { v: 1, stepId: 'code' };
        state.run.implementationContinuation = { ...policy };
        group.unitPlan = {
          revision: {
            v: 1,
            revision: accepted,
            parentRevision: null,
            sourceRef,
            finalCheckIds: [],
            units: [
              {
                id: 'unit',
                unitRevision: 'unit-1',
                goal: 'Preserve values',
                scope: [],
                criteria: [],
                requirementRefs: [sourceRef],
                findingRefs: [],
                dependsOn: [],
                checkIds: [],
              },
            ],
          },
          cursor: 0,
          units: [{ unitId: 'unit', status: 'active', criteria: [] }],
          assignments: [],
          history: [],
        };
        engine.save(state);
      });
      adapter = await links(h);
      const operator = operatorClient(h, adapter, client, state);
      expect(operator.actions()).toContain('strategy');
      const attempts = group.attempts.length;
      const plannerCalls = () => agentCalls(h).filter((call) => call.step === 'plan');
      const initialPlannerCalls = plannerCalls().length;
      expect(initialPlannerCalls).toBe(1);
      const reason = 'Keep the invariant but change the implementation approach';
      await operator.refuse(
        { action: 'strategy', parentRevision: 'stale-parent', reason },
        /strategy parent revision is stale/,
      );
      expect(plannerCalls()).toHaveLength(initialPlannerCalls);
      const strategy = await operator.commit({
        action: 'strategy',
        parentRevision: accepted,
        reason,
      });
      await until('gated fake recovery planner', () => {
        const attempt = group.attempts.at(-1);
        return (
          attempt?.input.review?.role === 'recovery' &&
          !!attempt.sessionId &&
          plannerCalls().length > initialPlannerCalls
        );
      });
      expect(await operator.replay(strategy.request)).toEqual(strategy.ack);
      expect(group.attempts).toHaveLength(attempts + 1);
      expect(plannerCalls()).toHaveLength(initialPlannerCalls + 1);
      const recovery = group.attempts.at(-1)!;
      expect(recovery).toMatchObject({
        stepId: 'plan',
        runtime: 'claude',
        status: 'running',
        input: { review: { role: 'recovery', reviewerStep: 'review' } },
      });
      expect(recovery.input.feedback).toContain(reason);
      expect(recovery.input.review?.findings).toEqual([open]);
      expect(group.unitPlan?.revision.revision).toBe(accepted);
    } finally {
      await closeFixture(h, adapter);
    }
  },
  30_000,
);
