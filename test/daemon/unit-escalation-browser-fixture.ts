import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import type { ObservationsView } from '../../src/feature/runs/types/index.ts';
import type { executionFixture } from './managed-checks-execution.ts';
import type { Harness } from './harness.ts';

export const baseModel = 'alpha/base';
export const repairModel = 'beta/repair';
export const pinReason = 'Unit escalation has no authorized route for provider alpha';
export const exhaustedReason = 'max_escalations_unit';

/** Same opt-in supervisor boundary as the continuation browser fixture. Only a gated,
 * childless test CLI may attest tree exit. No production source or build file is changed. */
export function controlWriter(root: string, tree: 'dist' | 'src') {
  const module = pathToFileURL(
    join(root, tree, `feature/agents/services/supervisor.${tree === 'dist' ? 'js' : 'ts'}`),
  ).href;
  const helper = pathToFileURL(join(root, 'test/daemon/implementation-supervisor.ts')).href;
  registerHooks({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (url !== module) return loaded;
      const source =
        typeof loaded.source === 'string'
          ? loaded.source
          : Buffer.from(loaded.source as Uint8Array).toString('utf8');
      const signature = 'export function launchProcess(';
      assert(source.includes(signature), 'unexpected supervisor entry');
      return {
        ...loaded,
        source:
          source.replace(signature, 'function nativeLaunchProcess(') +
          `\nimport { controlledLaunch } from ${JSON.stringify(helper)};\n` +
          'export function launchProcess(...args) { return controlledLaunch(nativeLaunchProcess, ...args); }\n',
      };
    },
  });
}

export function routedConfig(progressConfig: string) {
  return progressConfig
    .replace(
      '  specialists:',
      `  providers:
    alpha: { name: Alpha, access: [{ kind: cli, runtime: opencode, model_prefix: alpha }] }
    beta: { name: Beta, access: [{ kind: cli, runtime: opencode, model_prefix: beta }] }
  chains:
    baseline: { name: Baseline, mode: by_provider, runtimes: [{ provider: alpha, runtime: opencode, model: ${baseModel} }] }
    repair: { name: Repair, mode: by_provider, runtimes: [{ provider: beta, runtime: opencode, model: ${repairModel} }] }
  specialists:`,
    )
    .replace('runtime: opencode, model: anthropic/sonnet', 'runtime_chain: baseline')
    .replace('runtime: opencode, model: openai/strong', 'runtime_chain: repair')
    .replace('name: Planner,', 'name: Planner, runtime_chain: baseline,');
}

export async function startGroups(
  f: Awaited<ReturnType<typeof executionFixture>>,
  pinned: boolean,
  exhausted: boolean,
) {
  const { h } = f;
  const { descriptor, policy, codeCalls } =
    await import('./implementation-continuation-helpers.ts');
  const { startRun, until } = await import('./harness.ts');
  const { worktreePath } = await import('../../src/feature/runs/services/effects/worktrees.ts');
  h.script({
    plan: [{}],
    code: [{ usage: [{ input: 5, output: 7 }], waitFor: h.gate('code'), noReport: true }],
  });
  const { runId } = await startRun(h, {
    repository: h.repo,
    pipeline: 'feature',
    groups: [
      { title: 'Chosen group', task: 'Repair this fixture once' },
      { title: 'Neighbour group', task: 'Leave this implementation alone' },
    ],
    ...(pinned ? { provider: 'alpha' } : {}),
    singleUnit: { ...descriptor, budgetMs: 500000 },
    implementationContinuation: {
      ...policy,
      attemptTimeoutMs: 120000,
      unitWallMs: 500000,
      stepWallMs: 500000,
      stepAgentMs: 500000,
    },
    implementationProgress: { v: 1, mode: 'enforce' },
    progressObservations: { v: 1 },
    unitEscalation: {
      v: 1,
      useReviewSpecialist: true,
      maxPerUnit: exhausted ? 0 : 1,
      maxPerStep: 1,
      returnPolicy: 'after_repair',
    },
  });
  await until('two gated baseline writers', () => codeCalls(h).length === 2);
  const state = h.running.application.services.runs.states.get(runId);
  const [chosen, neighbour] = state.groups;
  assert(chosen && neighbour);
  const attempt = chosen.attempts.at(-1)!;
  assert.equal(attempt.model, baseModel);
  assert.equal(attempt.provider, 'alpha');
  const cwd = worktreePath(state, chosen);
  const sourceCall = codeCalls(h).find((call) => call.cwd === cwd)!;
  const read = (group = chosen.slug, seq = attempt.seq) =>
    h.call('run_observations', { runId, group, attempt: seq }) as Promise<ObservationsView>;
  return { runId, state, chosen, neighbour, attempt, sourceCall, read };
}

/** Record only routing arguments; the rest of the fake CLI log includes a worker token. */
export async function calls(h: Harness) {
  const { agentCalls } = await import('./implementation-continuation-helpers.ts');
  return agentCalls(h).map((call) => {
    const { group, args } = call as typeof call & { group: string; args: string[] };
    const index = args.findIndex((arg) => arg === '-m' || arg === '--model');
    return { group, step: call.step, model: index === -1 ? null : args[index + 1] };
  });
}
