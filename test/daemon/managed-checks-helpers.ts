import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { VerificationInputOptions } from '../../src/feature/runs/services/effects/verification-inputs/index.ts';
import { worktreePath } from '../../src/feature/runs/services/effects/worktrees.ts';
import type { Group, RunState } from '../../src/feature/runs/types/index.ts';
import { createWorkerServer } from '../../src/presentation/mcp/worker.ts';
import type { Send } from '../../src/presentation/mcp/tools.ts';
import { CONFIG } from '../feature/runs/review/helpers.ts';
import { startRun, until, type Harness } from './harness.ts';
import { policy } from './implementation-continuation-helpers.ts';

export const managedConfig = CONFIG.replace(
  'coder: { name: Coder, runtime: opencode, model: anthropic/sonnet }',
  'coder: { name: Coder, runtime: opencode, model: anthropic/sonnet, allow_commands: [npm run check] }',
).replace(
  'required_checks: [npm run check]',
  'required_checks: [npm run check], verification: { v: 1, revision: catalog-1, checks: [{ id: gate, command: npm run check, scope: final, source: fixture, revision: v1, argv: [npm, run, check], cwd: . }] }',
);

export function inputOptions(h: Harness, state: RunState, group: Group): VerificationInputOptions {
  return {
    worktree: worktreePath(state, group),
    argv: ['npm', 'run', 'check'],
    cwd: '.',
    invocationApproved: true,
    environment: {},
    configuration: {},
    checkCatalogRevision: 'catalog-1',
    planRevision: 'overridden-by-frozen-assignment',
    toolchain: {
      schemaVersion: 1,
      resolvedExecutable: h.environment.AIP_OPENCODE_BIN!,
      version: 'fake opencode 0.0.0',
      digest: 'fixture-toolchain-v1',
    },
    dependenciesComplete: true,
    externalInputs: {},
    provenIgnoredOutputs: [],
    isolation: 'exclusive',
    key: { version: 'fixture-daemon-key-1', bytes: new Uint8Array(32).fill(42) },
  };
}

function fakeCalls(h: Harness): { step: string; workerToken: string; cwd: string }[] {
  const path = join(h.fakeState, 'calls.jsonl');
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : [];
}

export const progressConfig = managedConfig.replace(
  '    feature:\n',
  '    feature:\n      continuation_envelope: { version: 1 }\n',
);

export async function heldImplementation(
  h: Harness,
  groups = 1,
  observations = false,
  progress?: 'off' | 'observe' | 'enforce',
  maxContinuations = 1,
) {
  const previous = fakeCalls(h).filter((call) => call.step === 'code').length;
  h.script({
    plan: [{}],
    code: [{ usage: [{ input: 5, output: 7 }], waitFor: h.gate('implementation'), noReport: true }],
  });
  const created = await startRun(h, {
    repository: h.repo,
    pipeline: 'feature',
    ...(progress
      ? {
          implementationProgress: { v: 1 as const, mode: progress },
          implementationContinuation: {
            ...policy,
            attemptTimeoutMs: 90000,
            unitWallMs: 500000,
            stepWallMs: 500000,
            stepAgentMs: 500000,
            maxContinuations,
          },
        }
      : {}),
    ...(observations
      ? {
          progressObservations: { v: 1 as const },
          singleUnit: {
            v: 1 as const,
            stepId: 'code',
            unitId: 'one',
            planRevision: 'p1',
            unitRevision: 'u1',
            inputRev: 'i1',
            budgetMs: 100000,
          },
        }
      : {}),
    ...(groups === 1
      ? { task: `Managed check integration fixture ${previous + 1}` }
      : {
          groups: Array.from({ length: groups }, (_, index) => ({
            title: `Managed check ${index + 1}`,
            task: `Managed check integration fixture ${index + 1}`,
          })),
        }),
  });
  await until(
    'gated fake implementation',
    () => fakeCalls(h).filter((call) => call.step === 'code').length >= previous + groups,
  );
  const state = h.running.application.services.runs.states.get(created.runId);
  const group = state.groups[0]!;
  const attempt = group.attempts.at(-1)!;
  if (attempt.stepId !== 'code' || attempt.status !== 'running')
    throw new Error('fixture did not reach the running implementation');
  const tokens = state.groups.map((one) => {
    const cwd = worktreePath(state, one);
    const call = fakeCalls(h).find((call) => call.step === 'code' && call.cwd === cwd);
    if (!call) throw new Error(`missing fake worker token for ${one.slug}`);
    return call.workerToken;
  });
  return {
    state,
    group,
    attempt,
    token: tokens[0]!,
    tokens,
  };
}

/** Real MCP validation and handlers, followed by the real daemon socket boundary. */
export async function worker(h: Harness, token: string) {
  const server = createWorkerServer({ token, split: false, send: h.call as Send });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'managed-check-integration', version: '1' });
  await server.connect(serverSide);
  await client.connect(clientSide);
  return {
    client,
    async close() {
      await client.close();
      await server.close();
    },
    call(operation: 'request' | 'status' | 'read_output', args: Record<string, unknown>) {
      return client.callTool({ name: `swarm_check_${operation}`, arguments: args });
    },
  };
}

export type Worker = Awaited<ReturnType<typeof worker>>;
export type ToolResult = Awaited<ReturnType<Worker['call']>>;

export function text(result: ToolResult): string {
  return (result.content as { text: string }[])[0]?.text ?? '';
}

export function value<T>(result: ToolResult): T {
  if (result.isError) throw new Error(text(result));
  return JSON.parse(text(result)) as T;
}
