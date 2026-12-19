import { Command } from 'commander';
import { z } from 'zod';
import { expect, vi } from 'vitest';
import { createOpencodeParser } from '../../src/feature/agents/clients/opencode/parser.ts';
import { transition, type Event } from '../../src/feature/runs/machine/index.ts';
import { runHandlers } from '../../src/presentation/ipc/handlers/runs.ts';
import { registerObservations as cli } from '../../src/presentation/cli/commands/observations/register.ts';
import { registerObservations as mcp } from '../../src/presentation/mcp/observations/register.ts';
import { plainStyle } from '../../src/presentation/format/index.ts';
import { observation } from '../feature/runs/verification/helpers.ts';
import { group } from '../feature/runs/helpers.ts';
import { temporaryStorage } from '../feature/storage.ts';
import type { IpcContext } from '../../src/presentation/ipc/handlers/types.ts';
import type { HostKit } from '../../src/presentation/mcp/host-kit.ts';
import type { CliIo } from '../../src/presentation/cli/io.ts';
import type { RunState, ObservationsView } from '../../src/feature/runs/types/index.ts';

const fake = vi.hoisted(() => ({ send: vi.fn(), output: vi.fn() }));
vi.mock('../../src/presentation/cli/context.ts', () => ({
  call: fake.send,
  bind: () => ({ context: () => ({}), output: fake.output }),
}));

export async function readAll(state: RunState, seq: number): Promise<ObservationsView> {
  const params = { runId: state.run.id, group: 'group-1', attempt: seq };
  const read = async () =>
    runHandlers.run_observations(params, {
      actor: { kind: 'local' },
      services: { runs: { states: { get: () => state } } },
    } as unknown as IpcContext);
  const before = structuredClone(state);
  const view = await read();
  fake.send.mockImplementation(read);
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
    String(seq),
    '--json',
  ]);
  expect(fake.output.mock.calls.at(-1)![2]).toEqual(view);
  let callback: (p: unknown) => Promise<unknown> = async () => null;
  mcp({
    runId: z.string(),
    options: { send: read },
    server: {
      registerTool(name: string, _schema: unknown, cb: typeof callback) {
        if (name === 'swarm_run_observations') callback = cb;
      },
    },
  } as unknown as HostKit);
  const result = (await callback({ run_id: state.run.id, group: 'group-1', attempt: seq })) as {
    content: { type: string; text: string }[];
  };
  const text = result.content.find((part) => part.type === 'text')!.text;
  expect(JSON.parse(text.split('```json\n')[1]!.split('\n```')[0]!)).toEqual(view);
  expect(state).toEqual(before);
  return view;
}

export async function readPersisted(state: RunState, seq: number): Promise<ObservationsView> {
  const view = await readAll(state, seq);
  const store = temporaryStorage();
  try {
    store.runs.saveRun(state);
    const loaded = store.runs.loadRun(state.run.id)!;
    expect(group(loaded).singleUnit).toEqual(group(state).singleUnit);
    expect(await readAll(loaded, seq)).toEqual(view);
  } finally {
    store.database.close();
  }
  return view;
}

export function fixture(create = createOpencodeParser) {
  const { state, attempt } = observation();
  state.run.progressObservations = { v: 1 };
  state.run.singleUnit = {
    v: 1,
    stepId: attempt.stepId,
    unitId: 'usage-unit',
    planRevision: 'p1',
    unitRevision: 'u1',
    inputRev: 'i1',
    budgetMs: 10000,
  };
  group(state).singleUnit = {
    ...state.run.singleUnit,
    spentMs: 123,
    admissions: [
      {
        admissionId: 'admission-usage',
        attemptSeq: attempt.seq,
        generation: attempt.generation,
        elapsedMs: 123,
        reservedMs: 456,
        finalTokens: 789,
        tokenUsageKnown: true,
        revoked: false,
        exited: false,
        spawned: true,
      },
    ],
  };
  const parser = create(true);
  const legacy = create(false);
  let at = 0;
  const apply = (event: Event) => {
    const before = structuredClone(state);
    expect(transition(state, event, 2000)).toEqual([]);
    const after = structuredClone(state);
    delete group(before).attempts[0]!.observations;
    delete group(after).attempts[0]!.observations;
    expect(after).toEqual(before);
  };
  const push = (event: unknown, timestamp: number | null = ++at) => {
    const line = JSON.stringify(event);
    parser.push(line);
    legacy.push(line);
    const facts = parser.observations!();
    for (const fact of facts) {
      apply({
        kind: 'attempt_observation',
        group: 'group-1',
        seq: attempt.seq,
        stamp: { epoch: 'usage', at: timestamp, fact },
      });
    }
    expect(parser.usage()).toEqual(legacy.usage());
    expect(parser.outcome()).toEqual(legacy.outcome());
  };
  return { state, attempt, push, parser, legacy, apply };
}
