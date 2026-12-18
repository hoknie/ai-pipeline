import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { ImplementationContinuation } from '../../src/feature/runs/types/unit/continuation.ts';
import { singleUnitScope } from '../../src/feature/runs/types/unit/index.ts';
import { CONFIG } from '../feature/runs/review/helpers.ts';
import { harness, startRun, until, type Harness } from './harness.ts';
import { writers } from './implementation-supervisor.ts';

export const continuationConfig = CONFIG.replace(
  '    feature:\n',
  '    feature:\n      continuation_envelope: { version: 1 }\n',
);
export const descriptor = {
  v: 1 as const,
  stepId: 'code',
  unitId: 'parser',
  planRevision: 'p7',
  unitRevision: 'u3',
  inputRev: 'i9',
  budgetMs: 5000,
};
export const policy: ImplementationContinuation = {
  v: 1,
  automatic: true,
  attemptTimeoutMs: 2000,
  maxContinuations: 1,
  minAttemptMs: 1000,
  unitWallMs: 20000,
  unitTokens: 10000,
  stepWallMs: 30000,
  stepAgentMs: 8000,
  stepTokens: 20000,
};
export const retained = {
  'lib.ts': 'export const value = 42;\n',
  'partial.txt': 'unfinished work\n',
};
export interface FakeCall {
  mode: string;
  args: string[];
  configPath?: string;
  step: string;
  cwd: string;
  workerToken: string;
  sessionId: string;
  resume: string | null;
  historyFile: string;
  home: string;
  message: string;
  prompt: string;
}
export function agentCalls(h: Harness): FakeCall[] {
  const path = join(h.fakeState, 'calls.jsonl');
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as FakeCall)
    : [];
}
export function codeCalls(h: Harness): FakeCall[] {
  return agentCalls(h).filter((call) => call.step === 'code');
}
export function browserWorkerDiagnostics(h: Harness) {
  return Object.fromEntries(
    ['reports.jsonl', 'tools.jsonl', 'worker.jsonl'].map((name) => {
      const path = join(h.fakeState, name);
      return [
        name,
        existsSync(path)
          ? readFileSync(path, 'utf8')
              .trim()
              .split('\n')
              .filter(Boolean)
              .map((line) => JSON.parse(line))
          : [],
      ];
    }),
  );
}
export function writerFor(h: Harness, index: number) {
  const call = codeCalls(h)[index]!;
  const writer = writers.filter((item) => item.cwd === call.cwd)[index];
  if (!writer) throw new Error(`missing controlled writer ${index}`);
  return writer;
}

export function restoreContinuationScript(h: Harness) {
  h.script({
    plan: [{}],
    code: [
      {
        write: retained,
        usage: [{ input: 100, output: 20 }],
        waitFor: h.gate('never'),
        noReport: true,
      },
      {
        read: Object.keys(retained),
        usage: [{ input: 100, output: 20 }],
        waitFor: h.gate('never'),
        noReport: true,
      },
    ],
  });
}

/** Let the browser's resumed implementation finish into a held real review. */
export function prepareBrowserReview(h: Harness) {
  h.script({
    code: [
      {},
      {
        usage: [{ input: 100, output: 20 }],
        waitFor: h.gate('browser-second-interruption'),
        noReport: true,
      },
      {
        read: Object.keys(retained),
        usage: [{ input: 100, output: 20 }],
        waitFor: h.gate('browser-implementation'),
        exitWaitFor: h.gate('browser-implementation-exit'),
        noReport: true,
      },
    ],
    review: [{ waitFor: h.gate('browser-review'), noReport: true }],
  });
}

/** Authenticate through the final built worker MCP, including the current admission scope. */
export async function reportBrowserImplementation(h: Harness, runId: string, entry: string) {
  const state = h.running.application.services.runs.states.get(runId);
  const group = state.groups[0]!;
  const attempt = group.attempts.at(-1)!;
  const token = codeCalls(h).at(-1)!.workerToken;
  const client = new Client({ name: 'p4-browser-worker', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry, 'mcp', '--worker', token, '--socket', h.socket],
    env: Object.fromEntries(
      Object.entries(h.environment).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
  });
  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: 'swarm_report',
      arguments: {
        singleUnit: singleUnitScope(state, group, attempt),
        verdict: 'done',
        summary: 'Controlled browser implementation completed',
        implementation: {
          files: Object.keys(retained),
          resolutions: [],
          checks: [
            { command: 'npm run check', result: 'passed', evidence: 'controlled fake check' },
          ],
        },
      },
    });
    if (result.isError)
      throw new Error(`Built worker rejected implementation: ${JSON.stringify(result)}`);
    return result;
  } finally {
    await client.close();
    await transport.close();
  }
}
export async function continuationFixture(
  patch: Partial<ImplementationContinuation> = {},
  options: Parameters<typeof harness>[2] = {},
  runtime?: Parameters<typeof harness>[3],
) {
  let now = 1_000_000;
  const h = await harness(
    continuationConfig,
    {
      AIP_FAKE_CONTROLLED_TREE: '1',
      AIP_FAKE_FIRST_SESSION_ID: 'session-1',
    },
    { now: () => now, ...options },
    runtime,
  );
  restoreContinuationScript(h);
  const start = async (enabled = true, budgetMs = descriptor.budgetMs) => {
    const created = await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      task: 'Recover interrupted parser implementation',
      singleUnit: { ...descriptor, budgetMs },
      ...(enabled ? { implementationContinuation: { ...policy, ...patch } } : {}),
    });
    await until('first implementation session saved before timeout', () => {
      const state = h.running.application.services.runs.states.get(created.runId);
      return codeCalls(h).length > 0 && !!state.groups[0]?.attempts.at(-1)?.sessionId;
    });
    const state = h.running.application.services.runs.states.get(created.runId);
    const group = state.groups[0]!;
    const attempt = group.attempts.at(-1)!;
    const scope = singleUnitScope(state, group, attempt)!;
    return { state, group, attempt, scope, runId: created.runId };
  };
  return {
    h,
    start,
    advance(ms: number) {
      now += ms;
    },
    async close() {
      // Release every gated fake before daemon shutdown; no processes survive failure.
      for (const writer of writers.filter(
        (item) =>
          item.cwd.startsWith(h.repo + '/.aip/') ||
          codeCalls(h).some((call) => call.cwd === item.cwd),
      ))
        await writer.proveExit();
      await h.close();
    },
  };
}

export async function expire(h: Harness, runId: string, seq: number) {
  const runs = h.running.application.services.runs;
  const state = runs.states.get(runId);
  await runs.engine.serial(() =>
    runs.engine.apply(state, {
      kind: 'timed_out',
      group: state.groups[0]!.slug,
      seq,
    }),
  );
}
