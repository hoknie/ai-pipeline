import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startDaemon } from '../../src/app/index.ts';
import { readObservationsClients } from './observations-read-clients.ts';
import { harness, startRun, until } from './harness.ts';
import { CONFIG } from '../feature/runs/review/helpers.ts';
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
      try {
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
        const ipc = await readObservationsClients(h, entry, params);
        expect(g.attempts).toHaveLength(count);
        expect(state.verificationReceipts ?? []).toEqual([]);
        expect(ipc.status).toBe(enabled ? 'observed' : 'off');
        if (enabled) {
          const empty = await readObservationsClients(h, entry, {
            runId: created.runId,
            group: g.slug,
            step: 'qa',
          });
          expect(empty).toMatchObject({ status: 'empty', attempt: null, observations: null });
          expect(g.attempts).toHaveLength(count);
        }
      } finally {
        await h.close();
      }
    },
    30000,
  );
});
