import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createWorkerServer } from '../../src/presentation/mcp/worker.ts';
import { requestSchema } from '../../src/presentation/ipc/contract/index.ts';
import { worktreePath } from '../../src/feature/runs/services/effects/worktrees.ts';
import { CONFIG } from '../feature/runs/review/helpers.ts';
import { harness, startRun, until } from './harness.ts';

const optedConfig = CONFIG.replace(
  'required_checks: [npm run check]',
  'required_checks: [npm run check], verification: { v: 1, revision: catalog-1, checks: [{ id: gate, command: npm run check, scope: final, source: fixture, revision: v1, argv: [npm, run, check], cwd: . }] }',
);

describe('worker check output through MCP and daemon IPC', () => {
  it('reads both sealed streams, repeats pages, checks ranges and revokes every operation', async () => {
    const h = await harness(optedConfig);
    let client: Client | undefined;
    let foreign: Client | undefined;
    try {
      h.script({ plan: [{}], code: [{ waitFor: h.gate('implementation'), noReport: true }] });
      const created = await startRun(h, { repository: h.repo, pipeline: 'feature', task: 'pages' });
      const calls = () => {
        const path = join(h.fakeState, 'calls.jsonl');
        return existsSync(path)
          ? readFileSync(path, 'utf8')
              .trim()
              .split('\n')
              .map((line) => JSON.parse(line))
          : [];
      };
      await until('held implementation', () => calls().some((call) => call.step === 'code'));
      const token = calls().find((call) => call.step === 'code').workerToken as string;
      const state = h.running.application.services.runs.states.get(created.runId);
      const group = state.groups[0]!;
      const attempt = group.attempts.at(-1)!;
      const options = {
        worktree: worktreePath(state, group),
        argv: ['npm', 'run', 'check'],
        cwd: '.',
        invocationApproved: true,
        environment: {},
        configuration: {},
        checkCatalogRevision: 'catalog-1',
        planRevision: 'frozen-assignment',
        toolchain: {
          schemaVersion: 1 as const,
          resolvedExecutable: h.environment.AIP_OPENCODE_BIN!,
          version: 'fixture',
          digest: 'fixture',
        },
        dependenciesComplete: true,
        externalInputs: {},
        provenIgnoredOutputs: [],
        isolation: 'exclusive' as const,
        key: { version: 'fixture', bytes: new Uint8Array(32).fill(42) },
      };
      const services = h.running.application.services;
      const started = await services.runs.verification.begin(
        {
          runId: state.run.id,
          groupId: group.slug,
          attemptSeq: attempt.seq,
          generation: attempt.generation,
          checkId: 'gate',
          invocationId: 'fixture-pages',
          eventId: 'start',
        },
        options,
        { secrets: [], redactionSafe: true },
      );
      const connect = async (workerToken: string) => {
        const server = createWorkerServer({
          token: workerToken,
          split: false,
          send: async (method, params) => {
            const request = requestSchema.parse({ method, params });
            return h.call(request.method, request.params);
          },
        });
        const [a, b] = InMemoryTransport.createLinkedPair();
        await server.connect(b);
        const connected = new Client({ name: 'test', version: '0' });
        await connected.connect(a);
        return connected;
      };
      client = await connect(token);
      foreign = await connect('foreign-token');
      const status = async () => {
        const result = await client!.callTool({
          name: 'swarm_check_status',
          arguments: { receiptId: started.id },
        });
        expect(result.isError).toBeFalsy();
        return JSON.parse((result.content as { text: string }[])[0]!.text);
      };
      expect(await status()).toMatchObject({
        receiptId: started.id,
        status: 'running',
        outputAvailable: false,
      });
      const read = (reader: Client, stream: string, offset: number, limit = 7) =>
        reader.callTool({
          name: 'swarm_check_read_output',
          arguments: { receiptId: started.id, stream, offset, limit },
        });
      const beforeSeal = await read(client, 'stdout', 0);
      expect(beforeSeal.isError).toBe(true);
      const streams = {
        stdout: 'first stdout\nsecond stdout\n',
        stderr: 'failure αβ\nmore errors\n',
      };
      for (const stream of ['stdout', 'stderr'] as const)
        await services.verificationLogs.append(
          started.logRef,
          stream,
          Buffer.from(streams[stream]),
        );
      await services.runs.verification.finish(
        state.run.id,
        started.id,
        {
          eventId: 'exit',
          endedAt: Date.now(),
          exitCode: 1,
          signal: null,
          timedOut: false,
          cancelled: false,
        },
        options,
      );
      expect(await status()).toMatchObject({
        receiptId: started.id,
        status: 'failed',
        exitCode: 1,
        outputAvailable: true,
        summary: `stdout:\n${streams.stdout}\nstderr:\n${streams.stderr}`,
      });
      for (const stream of ['stdout', 'stderr'] as const) {
        const chunks: Buffer[] = [];
        let offset = 0;
        for (;;) {
          const result = await read(client, stream, offset);
          expect(result.isError).toBeFalsy();
          const page = JSON.parse((result.content as { text: string }[])[0]!.text);
          expect(await read(client, stream, offset)).toEqual(result);
          chunks.push(Buffer.from(page.base64, 'base64'));
          expect(page.nextOffset).toBe(offset + chunks.at(-1)!.length);
          offset = page.nextOffset;
          if (page.eof) break;
        }
        expect(Buffer.concat(chunks).toString()).toBe(streams[stream]);
        const end = await read(client, stream, offset);
        expect(JSON.parse((end.content as { text: string }[])[0]!.text)).toMatchObject({
          eof: true,
          base64: '',
        });
      }
      expect((await read(client, 'stdout', 999999)).isError).toBe(true);
      expect((await read(foreign, 'stdout', 0)).isError).toBe(true);
      expect(state.verificationReceipts).toHaveLength(1);
      await h.call('cancel', { runId: state.run.id });
      for (const reader of [client, foreign]) {
        expect((await read(reader, 'stderr', 0)).isError).toBe(true);
        for (const [name, args] of [
          ['swarm_check_status', { receiptId: started.id }],
          ['swarm_check_request', { checkId: 'gate' }],
        ] as const)
          expect((await reader.callTool({ name, arguments: args })).isError).toBe(true);
      }
      expect(state.verificationReceipts).toHaveLength(1);
    } finally {
      await client?.close();
      await foreign?.close();
      await h.close();
    }
  }, 30_000);
});
