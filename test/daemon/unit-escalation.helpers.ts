import { existsSync, readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { singleUnitScope } from '../../src/feature/runs/types/index.ts';
import { revision } from '../feature/runs/unit-plan.helpers.ts';
import { startRun, until } from './harness.ts';
import { policy, writerFor } from './implementation-continuation-helpers.ts';
import { value, worker } from './managed-checks-helpers.ts';
import { chainConfig, current, heldStep, type ChainFixture } from './unit-plan-chain.helpers.ts';

// The repair candidate asks for full permissions and an extra MCP; the base grants neither.
// Model names alone are not provider bindings. Give each specialist a concrete chain route.
export const escalationConfig = chainConfig
  .replace(
    '  specialists:',
    `  providers:
    base: { name: Base, access: [{ kind: cli, runtime: opencode, model_prefix: anthropic }] }
    premium: { name: Premium, access: [{ kind: cli, runtime: opencode, model_prefix: openai }] }
  chains:
    ordinary: { name: Ordinary, mode: on_error, runtimes: [{ runtime: opencode, provider: base, model: anthropic/sonnet }] }
    repair: { name: Repair, mode: on_error, runtimes: [{ runtime: opencode, provider: premium, model: openai/strong }] }
  specialists:`,
  )
  .replace('name: Planner,', 'name: Planner, runtime_chain: ordinary,')
  .replace(
    'runtime: opencode, model: anthropic/sonnet, permissions: full',
    'runtime_chain: ordinary, permissions: edit, allow_commands: [npm test, npm run check, git status]',
  )
  .replace(
    'runtime: opencode, model: openai/strong, permissions: full',
    'runtime_chain: repair, permissions: full, mcp: { extra: { command: echo } }',
  );

export const task = 'Repair the second parser unit without weakening its criterion';

// An obsolete/missing usage ledger blocks paid escalation even on complete stdout.
export const escalationEnvironment = {
  AIP_FAKE_CONTROLLED_TREE: '1',
  AIP_FAKE_OPENCODE_V2: '1',
};

export async function startPlan(
  f: ChainFixture,
  pin: boolean,
  partialUsageAt?: number,
  candidates = ['strong'],
) {
  const { h } = f;
  const held = (name: string) => ({ waitFor: h.gate(name), noReport: true });
  h.script({
    plan: [held('plan-0')],
    code: [
      { name: 'first', answer: 1 },
      { name: 'second', answer: -1 },
      { name: 'second', answer: 2 },
      { name: 'third', answer: 3 },
    ].map(({ name, answer }, i) => ({
      ...held(`code-${i}`),
      usage: [{ input: i + 10, output: 4 }],
      ...(i === partialUsageAt
        ? {
            // Keep the fake CLI's session so only the usage report is incomplete.
            cliEvents: [{ event: { type: 'step_start', messageID: 'unfinished' } }],
          }
        : {}),
      write: { [`src/${name}.ts`]: `export const ${name} = ${answer};\n` },
    })),
  });
  const { runId } = await startRun(h, {
    repository: h.repo,
    pipeline: 'feature',
    task,
    provider: pin ? 'base' : null,
    unitPlan: { v: 1, stepId: 'code' },
    implementationContinuation: {
      ...policy,
      attemptTimeoutMs: 90_000,
      unitWallMs: 500_000,
      stepWallMs: 500_000,
      stepAgentMs: 500_000,
    },
    progressObservations: { v: 1 },
    implementationProgress: { v: 1, mode: 'enforce' },
    unitEscalation: {
      v: 1,
      candidates,
      maxPerUnit: 1,
      maxPerStep: 1,
      returnPolicy: 'after_repair',
    },
  });
  const planner = await heldStep(h, runId, 'plan', 0);
  const { state } = current(h, runId);
  await h.call('report', {
    token: planner.workerToken,
    verdict: 'done',
    summary: 'Three independently checked parser units',
    plan: revision(state),
  });
  h.open('plan-0');
  return runId;
}

export async function waitForOpenStep(f: ChainFixture, runId: string, index: number) {
  await heldStep(f.h, runId, 'code', index);
  const { log } = writerFor(f.h, index);
  await until(
    'OpenCode emitted the unfinished step before the test releases the process',
    () => existsSync(log) && readFileSync(log, 'utf8').includes('"messageID":"unfinished"'),
  );
}

/** Three independent supervised completions on the same inputs, via the worker MCP. */
export async function failSecondUnit(f: ChainFixture, runId: string) {
  const call = await heldStep(f.h, runId, 'code', 1).catch((error: unknown) => {
    const { group, attempt } = current(f.h, runId);
    throw new Error(
      `Second writer not ready: ${JSON.stringify({
        group: group.status,
        reason: group.reason,
        step: attempt.stepId,
        attempt: attempt.status,
        attemptReason: attempt.reason,
      })}`,
      { cause: error },
    );
  });
  const { state, group, attempt } = current(f.h, runId);
  const scope = singleUnitScope(state, group, attempt)!;
  expect(scope.unitId).toBe('second');
  const client = await worker(f.h, call.workerToken);
  const receiptIds: string[] = [];
  try {
    for (let i = 0; i < 3; i++) {
      const index = f.starts;
      const previousId = receiptIds.at(-1);
      const result = value<{ receiptId: string }>(
        await client.call('request', {
          checkId: 'target',
          singleUnit: scope,
          ...(previousId
            ? { rerun: { previousId, reason: 'Reproduce failing parser assertion' } }
            : {}),
        }),
      );
      receiptIds.push(result.receiptId);
      await f.finish(index, 1, {
        parser: 'aip-check-v1',
        checkId: 'target',
        testId: 'parser.fixture',
        causeClass: 'assertion',
        causeCode: 'missing-input',
      });
      await until(
        'independent failed receipt and released executor',
        () =>
          f.releases === index + 1 &&
          state.verificationReceipts?.find((r) => r.id === result.receiptId)?.status === 'failed',
      );
      if (i < 2) expect(attempt.progressDecision?.class).not.toBe('repeated-error');
    }
  } finally {
    await client.close();
  }
  expect(new Set(receiptIds).size).toBe(3);
  return { call, group, state, attempt, scope, receiptIds };
}
