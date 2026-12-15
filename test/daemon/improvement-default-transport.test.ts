import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { ImprovementSettingsView } from '../../src/presentation/ipc/contract/index.ts';
import { finish, group, run, step } from '../feature/runs/helpers.ts';
import { harness, PIPELINE_CONFIG, until, type Harness } from './harness.ts';

let current: Harness | undefined;
const directories: string[] = [];
afterEach(async () => {
  await current?.close();
  current = undefined;
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function transport() {
  const directory = mkdtempSync(join(tmpdir(), 'aip-analysis-cli-'));
  directories.push(directory);
  const command = join(directory, 'claude');
  const calls = join(directory, 'calls.jsonl');
  writeFileSync(
    command,
    `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log(process.env.AIP_BOUNDED_VERSION || '2.1.300 (Claude Code)'); process.exit(0); }
const input = JSON.parse(args[args.indexOf('-p') + 1]);
const env = Object.fromEntries(['CLAUDE_CODE_MAX_OUTPUT_TOKENS','MAX_THINKING_TOKENS','CLAUDE_CODE_MAX_RETRIES','CLAUDE_CODE_NONSTREAMING_TIMEOUT_RETRIES','CLAUDE_CODE_RETRY_WATCHDOG','DISABLE_COMPACT'].map(key=>[key,process.env[key]]));
fs.appendFileSync(process.env.AIP_BOUNDED_CALLS, JSON.stringify({args, env, cwd: process.cwd()}) + '\\n');
const model = args[args.indexOf('--model') + 1];
if (process.env.AIP_BOUNDED_UNAVAILABLE === model) { console.log(JSON.stringify({is_error:true,result:'Model not found'})); process.exit(0); }
if (process.env.AIP_BOUNDED_MODEL_ERROR) { console.error('Model not found'); process.exit(1); }
const conflict = input.facts.every(f=>f.reason === 'apply_conflict');
const target = conflict ? input.targets[0] : input.targets.find(t=>t.step === 'review');
const response = {patternId:input.patternId,sourceIds:input.facts.map(f=>f.sourceId),hypothesis:'Require review evidence in the instruction',target,predictedSignal:{code:conflict?'apply_conflict':'review_return',direction:'decrease'}};
console.log(JSON.stringify({result:JSON.stringify(response),modelUsage:{[process.env.AIP_BOUNDED_ACTUAL_MODEL || model]:{}},total_cost_usd:0.01,usage:{input_tokens:90,output_tokens:10}}));
`,
  );
  chmodSync(command, 0o755);
  return { command, calls };
}

async function enable(h: Harness, mode: 'proposals' | 'automatic_probes', model = 'sonnet') {
  await h.call('repository_add', { path: h.repo });
  for (const scope of ['global', 'project'] as const) {
    const address = scope === 'global' ? { scope } : { scope, repository: h.repo };
    const before = (await h.call('improvement_settings_get', address)) as ImprovementSettingsView;
    expect(
      await h.call('improvement_settings_set', {
        ...address,
        expectedRevision: before.revision,
        patch: {
          mode,
          projects: [h.repo],
          pipelines: ['feature'],
          changes: ['additional_prompt'],
          agent: 'claude',
          model,
          min_roots: 2,
          analysis_period: 1,
          analysis: {
            cost: 30,
            tokens: 3_000_000,
            per_attempt_cost: 12,
            per_attempt_tokens: 1_010_000,
            timeout: 60,
          },
          generation: { cost: 10, tokens: 1000, per_attempt_cost: 1, per_attempt_tokens: 100 },
        },
      }),
    ).toMatchObject({ ok: true });
  }
}

function seed(h: Harness, delivery = false) {
  const now = Date.now();
  for (const id of ['source-one', 'source-two']) {
    const state = run(1, { id, now: now - 100 });
    state.run.repository = h.repo;
    state.run.origin = 'ordinary';
    state.run.config = h.running.application.services.config.load(h.repo);
    step(state, now - 90);
    finish(state, 'done', { now: now - 80 });
    if (delivery) {
      group(state).status = 'merged';
      group(state).delivery.history = [
        { kind: 'apply_conflict', at: now - 60, files: ['file.ts'] },
      ];
    } else {
      step(state, now - 70);
      finish(state, 'rejected', { now: now - 60 });
      group(state).status = 'failed';
    }
    state.run.finishedAt = now - 50;
    h.running.application.services.runs.states.add(state);
    h.running.application.services.runs.states.write(state);
  }
}

it.each([
  { mode: 'proposals', model: 'sonnet' },
  { mode: 'automatic_probes', model: 'sonnet' },
  { mode: 'proposals', model: 'claude-sonnet-5-5' },
] as const)(
  'uses the default bounded CLI transport, with real limits, in $mode ($model)',
  async ({ mode, model }) => {
    const fake = transport();
    const h = (current = await harness(PIPELINE_CONFIG, {
      EXPERIMENTAL_IMPROVEMENTS: '1',
      AIP_CLAUDE_BIN: fake.command,
      AIP_BOUNDED_CALLS: fake.calls,
    }));
    await enable(h, mode, model);
    seed(h);
    const saved = () =>
      h.running.application.services.improvements.state.list({ repository: h.repo }).items;
    await until('default transport hypothesis', () => {
      const state = saved()[0];
      // The analysis transport is bounded, but this fixture deliberately does not budget
      // generation for the default CLI. Its admission must fail closed after the hypothesis.
      if (state?.stage === 'failed') {
        expect(mode).toBe('automatic_probes');
        expect(state.reason?.code).toBe('improvements.budget_unbounded');
        return true;
      }
      return state?.stage === 'hypothesis' && mode === 'proposals';
    });
    expect(saved()[0]?.entities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'hypothesis',
          sourceRootIds: ['source-one', 'source-two'],
        }),
      ]),
    );
    const calls = () =>
      readFileSync(fake.calls, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    expect(calls()).toHaveLength(1);
    const call = calls()[0];
    for (const [flag, value] of [
      ['--max-turns', '1'],
      ['--max-budget-usd', '11.045056'],
      ['--model', 'claude-sonnet-5-5'],
      ['--tools', ''],
      ['--mcp-config', '{"mcpServers":{}}'],
      ['--setting-sources', ''],
    ])
      expect(call.args[call.args.indexOf(flag) + 1]).toBe(value);
    expect(call.args).toEqual(
      expect.arrayContaining(['--bare', '--strict-mcp-config', '--no-session-persistence']),
    );
    expect(JSON.parse(call.args[call.args.indexOf('--settings') + 1])).toEqual({
      disableAllHooks: true,
      fallbackModel: [],
    });
    for (const flag of ['--resume', '--continue', '--add-dir', '--allowedTools', '--plugin-dir'])
      expect(call.args).not.toContain(flag);
    const prompt = call.args[call.args.indexOf('-p') + 1];
    expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(65_536);
    expect(Object.keys(JSON.parse(prompt)).sort()).toEqual([
      'facts',
      'patternId',
      'pipeline',
      'targets',
    ]);
    expect(JSON.parse(prompt).targets).toEqual([
      { pipeline: 'feature', step: 'code', changeKind: 'additional_prompt' },
      { pipeline: 'feature', step: 'review', changeKind: 'additional_prompt' },
    ]);
    for (const fact of JSON.parse(prompt).facts)
      expect(Object.keys(fact).sort()).toEqual([
        'at',
        'evidenceRef',
        'reason',
        'rootId',
        'sourceId',
        'step',
      ]);
    expect(call.env).toMatchObject({
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '4096',
      MAX_THINKING_TOKENS: '0',
      CLAUDE_CODE_MAX_RETRIES: '0',
      CLAUDE_CODE_NONSTREAMING_TIMEOUT_RETRIES: '0',
      CLAUDE_CODE_RETRY_WATCHDOG: '',
      DISABLE_COMPACT: '1',
    });
    expect(call.cwd).not.toBe(h.repo);
    expect(
      h.running.application.services.improvements.agentBudget.get(saved()[0]!.id, 'analysis', 1),
    ).toMatchObject({
      reserved: 11.045056,
      reservedTokens: 1004096,
      measured: 0.01,
      measuredTokens: 100,
    });
    await h.restart();
    await h.running.application.services.improvements.discovery.tick();
    expect(calls()).toHaveLength(1);
  },
);

it.each([
  { AIP_BOUNDED_VERSION: '2.1.100 (Claude Code)' },
  { AIP_BOUNDED_VERSION: '2.1.284 (Claude Code)' },
  { ANTHROPIC_CUSTOM_HEADERS: 'anthropic-beta: context-1m-2025-08-07' },
])('leaves unsupported versions, headers and runtimes unbounded (%j)', async (environment) => {
  const fake = transport();
  const h = (current = await harness(PIPELINE_CONFIG, {
    EXPERIMENTAL_IMPROVEMENTS: '1',
    AIP_CLAUDE_BIN: fake.command,
    AIP_BOUNDED_CALLS: fake.calls,
    ...environment,
  }));
  await enable(h, 'proposals');
  const input = {
    repository: h.repo,
    pipeline: 'feature',
    policyRevision: 'unused',
    patternId: 'p',
    facts: [],
  };
  for (const agent of ['claude', 'opencode']) {
    expect(
      await h.running.application.services.improvements.analysis.run({
        ...input,
        id: `unsupported-${agent}`,
        selection: { agent, provider: null, model: 'sonnet' },
      }),
    ).toMatchObject({ status: 'unavailable', reason: { code: 'improvements.budget_unbounded' } });
  }
  expect(
    h.running.application.database.prepare('SELECT * FROM improvement_agent_budgets').all(),
  ).toEqual([]);
});

it('uses an actual instruction target for two independent delivery conflicts', async () => {
  const fake = transport();
  const h = (current = await harness(PIPELINE_CONFIG, {
    EXPERIMENTAL_IMPROVEMENTS: '1',
    AIP_CLAUDE_BIN: fake.command,
    AIP_BOUNDED_CALLS: fake.calls,
  }));
  await enable(h, 'proposals');
  seed(h, true);
  const saved = () =>
    h.running.application.services.improvements.state.list({ repository: h.repo }).items;
  await until('delivery hypothesis', () => saved()[0]?.stage === 'hypothesis');
  expect(saved()[0]?.entities).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'hypothesis',
        sourceRootIds: ['source-one', 'source-two'],
        target: { pipeline: 'feature', step: 'code', changeKind: 'additional_prompt' },
        expectedSignal: 'apply_conflict:decrease',
      }),
    ]),
  );
  const call = JSON.parse(readFileSync(fake.calls, 'utf8').trim());
  const input = JSON.parse(call.args[call.args.indexOf('-p') + 1]);
  expect(input.facts).toHaveLength(2);
  expect(input.facts.every((fact: { step: string }) => fact.step === 'delivery')).toBe(true);
  expect(input.targets.some((target: { step: string }) => target.step === 'delivery')).toBe(false);
  expect(Buffer.byteLength(JSON.stringify(input.targets))).toBeLessThanOrEqual(8192);
  expect(call.args[call.args.indexOf('--system-prompt') + 1]).toContain(
    'Choose target only from supplied targets',
  );
});

it.each([
  { AIP_BOUNDED_UNAVAILABLE: 'claude-sonnet-5-5' },
  { AIP_BOUNDED_ACTUAL_MODEL: 'claude-opus-5-5' },
  { AIP_BOUNDED_MODEL_ERROR: '1' },
])('does not accept unavailable or substituted native pins (%j)', async (environment) => {
  const fake = transport();
  const h = (current = await harness(PIPELINE_CONFIG, {
    EXPERIMENTAL_IMPROVEMENTS: '1',
    AIP_CLAUDE_BIN: fake.command,
    AIP_BOUNDED_CALLS: fake.calls,
    ...environment,
  }));
  await enable(h, 'proposals');
  seed(h);
  const saved = () =>
    h.running.application.services.improvements.state.list({ repository: h.repo }).items;
  await until('unavailable pin failure', () => saved()[0]?.stage === 'failed');
  expect(saved()[0]?.reason?.code).toBe('improvements.analysis_model_unavailable');
  expect(saved()[0]?.entities.some((entity) => entity.kind === 'hypothesis')).toBe(false);
  expect(
    h.running.application.services.improvements.agentBudget.get(saved()[0]!.id, 'analysis', 1),
  ).toMatchObject({
    reserved: 11.045056,
    reservedTokens: 1004096,
    measured: null,
    measuredTokens: null,
  });
  await h.running.application.services.improvements.discovery.tick();
  expect(readFileSync(fake.calls, 'utf8').trim().split('\n')).toHaveLength(1);
});

it('rejects the combined facts and targets prompt before reserving or invoking the CLI', async () => {
  const fake = transport();
  const config = `swarm:
  specialists: { coder: { name: Coder } }
  pipelines:
    feature:
      steps:
${Array.from({ length: 32 }, (_, index) => `        - { id: code-${index}-${'x'.repeat(80)}, specialist: coder }`).join('\n')}
`;
  const h = (current = await harness(config, {
    EXPERIMENTAL_IMPROVEMENTS: '1',
    AIP_CLAUDE_BIN: fake.command,
    AIP_BOUNDED_CALLS: fake.calls,
  }));
  await enable(h, 'proposals');
  const input = {
    id: 'combined-input',
    repository: h.repo,
    pipeline: 'feature',
    policyRevision: 'unused-before-reservation',
    patternId: 'pattern',
    selection: { agent: 'claude', provider: null, model: 'sonnet' },
    facts: [{ evidenceRef: 'x'.repeat(65_000) }],
  };
  // Facts alone fit; the independently bounded target catalog takes the full
  // transport prompt over its limit.
  expect(Buffer.byteLength(JSON.stringify(input))).toBeLessThan(65_536);
  const improvements = h.running.application.services.improvements;
  expect(await improvements.analysis.run(input)).toMatchObject({
    status: 'unavailable',
    reason: { code: 'improvements.analysis_input' },
  });
  expect(improvements.agentBudget.reservations(h.repo, input.id)).toEqual([]);
  expect(existsSync(fake.calls)).toBe(false);
  expect(improvements.agentBudget.usage('analysis', Date.now())).toMatchObject({
    charged: 0,
    chargedTokens: 0,
    active: 0,
  });
  seed(h, true);
  await until(
    'budget still available for valid analysis',
    () => improvements.state.list({ repository: h.repo }).items[0]?.stage === 'hypothesis',
  );
  expect(readFileSync(fake.calls, 'utf8').trim().split('\n')).toHaveLength(1);
});

it('bounds the separate actual-target catalog for a large pipeline', async () => {
  const fake = transport();
  const config = `swarm:
  specialists: { coder: { name: Coder } }
  pipelines:
    feature:
      steps:
${Array.from({ length: 40 }, (_, index) => `        - { id: code-${index}, specialist: coder }`).join('\n')}
`;
  const h = (current = await harness(config, {
    EXPERIMENTAL_IMPROVEMENTS: '1',
    AIP_CLAUDE_BIN: fake.command,
    AIP_BOUNDED_CALLS: fake.calls,
  }));
  await enable(h, 'proposals');
  seed(h, true);
  await until(
    'bounded catalog hypothesis',
    () =>
      h.running.application.services.improvements.state.list({ repository: h.repo }).items[0]
        ?.stage === 'hypothesis',
  );
  const call = JSON.parse(readFileSync(fake.calls, 'utf8').trim());
  const input = JSON.parse(call.args[call.args.indexOf('-p') + 1]);
  expect(input.targets).toHaveLength(32);
  expect(input.targets[0]).toEqual({
    pipeline: 'feature',
    step: 'code-0',
    changeKind: 'additional_prompt',
  });
  expect(input.targets[31].step).toBe('code-31');
  expect(Buffer.byteLength(JSON.stringify(input.targets))).toBeLessThanOrEqual(8192);
});
