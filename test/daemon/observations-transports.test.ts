import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { startDaemon } from '../../src/app/index.ts';
import { createHostServer } from '../../src/presentation/mcp/host.ts';
import type { Send } from '../../src/presentation/mcp/tools.ts';
import { harness, startRun, until } from './harness.ts';
import { CONFIG } from '../feature/runs/review/helpers.ts';
import type { ObservationsView } from '../../src/feature/runs/types/index.ts';

const exec = promisify(execFile);
const entry = join(import.meta.dirname, '../../src/cli/main.ts');

describe('actual CLI process, host MCP and IPC read the same daemon projection', () => {
  it.each([true, false])(
    'returns the same partial/off state without execution (enabled=%s)',
    async (enabled) => {
      const h = await harness(
        CONFIG.replace(
          'runtime: opencode, model: anthropic/sonnet',
          'runtime: claude, model: sonnet',
        ),
        {},
        {},
        {
          startDaemon,
          entry: [process.execPath, entry],
          cliState: true,
        },
      );
      const server = createHostServer({ send: h.call as Send, cwd: h.repo });
      const client = new Client({ name: 'observation-acceptance', version: '1' });
      try {
        const [a, b] = InMemoryTransport.createLinkedPair();
        await server.connect(b);
        await client.connect(a);
        const cliEvents = Array.from({ length: 130 }, (_, id) => ({
          event: {
            type: 'assistant',
            message: {
              content: [
                {
                  type: 'tool_use',
                  id: `t${id}`,
                  name: 'Read',
                  input: { path: '/private/hidden' },
                },
              ],
            },
          },
        }));
        h.script({ plan: [{}], code: [{ cliEvents, waitFor: h.gate('exit'), noReport: true }] });
        const created = await startRun(h, {
          repository: h.repo,
          pipeline: 'feature',
          task: `Transport fixture ${enabled}`,
          ...(enabled
            ? {
                singleUnit: {
                  v: 1 as const,
                  stepId: 'code',
                  unitId: 'one',
                  planRevision: 'p1',
                  unitRevision: 'u1',
                  inputRev: 'i1',
                  budgetMs: 10000,
                },
                progressObservations: { v: 1 as const },
              }
            : {}),
        });
        const state = h.running.application.services.runs.states.get(created.runId);
        const g = state.groups[0]!;
        await until('held transport fixture', () =>
          g.attempts.some(
            (a) =>
              a.stepId === 'code' &&
              (enabled ? (a.observations?.watermark.claude ?? 0) >= 194 : true),
          ),
        );
        await h.running.application.services.runs.engine.serial(async () => undefined);
        const attempt = g.attempts.find((a) => a.stepId === 'code')!;
        const count = g.attempts.length;
        const params = { runId: created.runId, group: g.slug, attempt: attempt.seq };
        const ipc = (await h.call('run_observations', params)) as ObservationsView;
        const cli = await exec(
          process.execPath,
          [
            entry,
            'observations',
            created.runId,
            '--group',
            g.slug,
            '--attempt',
            String(attempt.seq),
            '--json',
          ],
          {
            cwd: h.repo,
            env: h.environment,
            timeout: 15000,
          },
        );
        expect(JSON.parse(cli.stdout)).toEqual(ipc);
        const mcp = await client.callTool({
          name: 'swarm_run_observations',
          arguments: { run_id: created.runId, group: g.slug, attempt: attempt.seq },
        });
        expect(mcp.isError).not.toBe(true);
        const text = (mcp.content as { type: string; text: string }[]).find(
          (part) => part.type === 'text',
        )!.text;
        const block = /```json\n([\s\S]*)\n```/.exec(text)!;
        expect(JSON.parse(block[1]!)).toEqual(ipc);
        expect(g.attempts).toHaveLength(count);
        expect(state.verificationReceipts ?? []).toEqual([]);
        expect(ipc.status).toBe(enabled ? 'observed' : 'off');
      } finally {
        await client.close();
        await server.close();
        await h.close();
      }
    },
    30000,
  );
});
