import { Command } from 'commander';
import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import { runHandlers } from '../../src/presentation/ipc/handlers/runs.ts';
import { runMethods } from '../../src/presentation/ipc/handlers/access/method-runs.ts';
import { registerObservations as cli } from '../../src/presentation/cli/commands/observations/register.ts';
import { registerObservations as mcp } from '../../src/presentation/mcp/observations/register.ts';
import { plainStyle } from '../../src/presentation/format/index.ts';
import { observation } from '../feature/runs/verification/helpers.ts';
import { emptyObservations } from '../../src/feature/runs/machine/observations/reduce.ts';
import type { IpcContext } from '../../src/presentation/ipc/handlers/types.ts';
import type { HostKit } from '../../src/presentation/mcp/host-kit.ts';
import type { CliIo } from '../../src/presentation/cli/io.ts';

const fake = vi.hoisted(() => ({ send: vi.fn(), output: vi.fn() }));
vi.mock('../../src/presentation/cli/context.ts', () => ({
  call: fake.send,
  bind: () => ({ context: () => ({}), output: fake.output }),
}));

describe('same read-only IPC/CLI/host-MCP observation projection', () => {
  it('checks log read authority independently and hides missing/denied paths without restoring output', async () => {
    const f = observation();
    f.state.run.progressObservations = { v: 1 };
    f.attempt.observations = emptyObservations('logs');
    f.attempt.observations.progress = [{ kind: 'receipt', ref: 'receipt:0' }];
    f.state.verificationReceipts = [{ ...f.start, status: 'passed', completion: f.completion }];
    const metadata = vi.fn(async () => {
      throw new Error('/private/secret argv=Bearer hidden');
    });
    const context = {
      actor: { kind: 'local' },
      services: { runs: { states: { get: () => f.state } }, verificationLogs: { metadata } },
    } as unknown as IpcContext;
    const params = { runId: f.state.run.id, group: 'group-1', attempt: f.attempt.seq };
    const before = structuredClone(f.state);
    const view = await runHandlers.run_observations(params, context);
    expect(view.references).toEqual([
      { ref: 'receipt:0', record: 'available', log: 'unavailable' },
    ]);
    expect(JSON.stringify(view)).not.toMatch(/private|secret|Bearer|argv/);
    expect(await runHandlers.run_observations(params, context)).toEqual(view);
    expect(f.state).toEqual(before);
    expect(metadata).toHaveBeenCalledTimes(2);
    await expect(
      runHandlers.run_observations({ ...params, group: 'foreign' }, context),
    ).rejects.toThrow('scope');
    expect(metadata).toHaveBeenCalledTimes(2);
  });
  it('uses run.read, validates exact scope, and all clients return the same off/empty projection', async () => {
    const { state, attempt } = observation();
    const context = {
      actor: { kind: 'local' },
      services: { runs: { states: { get: () => state } } },
    } as unknown as IpcContext;
    expect(runMethods.run_observations.action).toBe('run.read');
    const params = { runId: state.run.id, group: 'group-1', attempt: attempt.seq };
    const off = await runHandlers.run_observations(params, context);
    expect(off.status).toBe('off');
    state.run.progressObservations = { v: 1 };
    expect((await runHandlers.run_observations(params, context)).status).toBe('empty');
    attempt.observations = emptyObservations('epoch-1');
    attempt.observations.coverage = 'partial';
    const view = await runHandlers.run_observations(params, context);
    expect(view.status).toBe('observed');
    await expect(
      runHandlers.run_observations({ ...params, group: 'foreign' }, context),
    ).rejects.toThrow('scope');
    fake.send.mockResolvedValue(view);
    const program = new Command();
    cli(program, {} as CliIo, plainStyle);
    await program.parseAsync([
      'node',
      'aip',
      'observations',
      state.run.id,
      '--group',
      'group-1',
      '--attempt',
      String(attempt.seq),
      '--json',
    ]);
    expect(fake.send).toHaveBeenLastCalledWith({}, 'run_observations', params);
    expect(fake.output.mock.calls.at(-1)![2]).toEqual(view);
    let callback: (p: unknown) => Promise<unknown> = async () => null;
    const send = vi.fn(async () => view);
    mcp({
      runId: z.string(),
      options: { send },
      server: {
        registerTool(name: string, _schema: unknown, cb: typeof callback) {
          if (name !== 'swarm_run_observations') return;
          callback = cb;
        },
      },
    } as unknown as HostKit);
    const result = await callback({ run_id: state.run.id, group: 'group-1', attempt: attempt.seq });
    expect(send).toHaveBeenCalledExactlyOnceWith('run_observations', params);
    expect(JSON.stringify(result)).toContain('Unknown is not zero');
    expect(JSON.stringify(result)).toContain('partial');
    expect(await runHandlers.run_observations(params, context)).toEqual(view);
  });
});
