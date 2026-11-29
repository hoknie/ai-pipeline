import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { BoundedClaudeGeneratorClient } from '../../src/feature/improvements/clients/bounded/generator.ts';
import type { GenerationCallInput } from '../../src/feature/improvements/types/generation-call.ts';
import { improvementGenerator } from '../../src/app/improvements/generator.ts';
import type { ConfigService } from '../../src/feature/swarm-config/services/index.ts';
import type { AgentsService } from '../../src/feature/agents/services/index.ts';

const directories: string[] = [];
afterEach(() =>
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);
const input: GenerationCallInput = {
  id: 'prepare:h',
  repository: '/never-enter-project',
  pipeline: 'p',
  policyRevision: 'r',
  patternId: 'retry',
  facts: {},
  hypothesis: { id: 'h' } as GenerationCallInput['hypothesis'],
  baseSnapshot: '{"runtimes":{"claude":{"env":{"API_KEY":"do-not-send"}}}}',
  generationContext: { additionalPrompt: 'frozen', availableSkills: ['verification'] },
  selection: { agent: 'claude', provider: null, model: 'sonnet' },
};
const bound = {
  model: 'claude-sonnet-5-5',
  upperBound: 11.045056,
  upperBoundTokens: 1_004_096,
  timeoutMs: 60_000,
  guaranteed: true,
};

function setup(mode = 'success', version = '2.1.285') {
  const directory = mkdtempSync(join(tmpdir(), 'aip-generation-cli-'));
  directories.push(directory);
  const command = join(directory, 'fake.sh');
  const script = join(directory, 'fake.cjs');
  const log = join(directory, 'invocation.json');
  writeFileSync(
    command,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo '${version}'; exit 0; fi\nexec '${process.execPath}' '${script}' "$@"\n`,
  );
  writeFileSync(
    script,
    `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(process.env.CALL_LOG, JSON.stringify({pid:process.pid,cwd:process.cwd(),files:fs.readdirSync('.'),args:process.argv.slice(2),env:process.env}));
if (process.env.MODE === 'hang') { setInterval(()=>{},1000); }
else console.log(JSON.stringify({result:process.env.MODE === 'malformed' ? '{broken' : JSON.stringify({schemaVersion:1,operation:{kind:'additional_prompt',text:'Check bounded evidence'}}),modelUsage:{[process.env.MODE === 'wrong-model' ? 'other' : 'claude-sonnet-5-5']:{}},total_cost_usd:0.01,usage:{input_tokens:10,output_tokens:20}}));
`,
  );
  chmodSync(command, 0o755);
  const client = new BoundedClaudeGeneratorClient(() => ({
    command,
    environment: {
      PATH: process.env.PATH,
      HOME: directory,
      XDG_CONFIG_HOME: directory,
      XDG_STATE_HOME: directory,
      CALL_LOG: log,
      MODE: mode,
    },
  }));
  return { client, log, command };
}

it('runs an isolated single-turn tool-free CLI with pinned model and retry suppression', async () => {
  const { client, log } = setup();
  const guarantee = bound;
  const response = await client.generate(
    { ...input, guarantee, maxOutputBytes: 65_536 },
    new AbortController().signal,
  );
  expect(response).toMatchObject({
    response: { schemaVersion: 1, operation: { kind: 'additional_prompt' } },
    cost: 0.01,
    tokens: 30,
  });
  const invocation = JSON.parse(readFileSync(log, 'utf8'));
  expect(invocation.cwd).not.toBe(input.repository);
  expect(invocation.files).toEqual([]);
  const prompt = invocation.args[invocation.args.indexOf('-p') + 1];
  expect(prompt).toContain('verification');
  expect(prompt).not.toContain('do-not-send');
  expect(existsSync(invocation.cwd)).toBe(false);
  expect(invocation.args).toEqual(
    expect.arrayContaining([
      '--bare',
      '--tools',
      '',
      '--no-session-persistence',
      '--strict-mcp-config',
      '--max-turns',
      '1',
    ]),
  );
  expect(invocation.args[invocation.args.indexOf('--model') + 1]).toBe('claude-sonnet-5-5');
  expect(invocation.env).toMatchObject({
    CLAUDE_CODE_MAX_RETRIES: '0',
    CLAUDE_CODE_NONSTREAMING_TIMEOUT_RETRIES: '0',
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: '4096',
  });
});

it.each(['2.1.284', '2.2.1', '3.0.0'])(
  'refuses unreviewed CLI version %s before paid execution',
  async (version) => {
    const { client, log } = setup('success', version);
    const guarantee = bound;
    await expect(
      client.generate(
        { ...input, guarantee, maxOutputBytes: 65_536 },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'improvements.budget_unbounded' });
    expect(existsSync(log)).toBe(false);
  },
);

it('refuses to send a full baseline when no minimal trusted generation context was supplied', async () => {
  const { client, log } = setup();
  await expect(
    client.generate(
      { ...input, generationContext: undefined, guarantee: bound, maxOutputBytes: 65_536 },
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: 'improvements.budget_unbounded' });
  expect(existsSync(log)).toBe(false);
});

it('rejects fallback model responses even when their JSON looks valid', async () => {
  const { client } = setup('wrong-model');
  await expect(
    client.generate(
      { ...input, guarantee: bound, maxOutputBytes: 65_536 },
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: 'improvements.generation_model_unavailable' });
});

it('kills the actual fake CLI on timeout and cleans its isolated working directory', async () => {
  const { client, log } = setup('hang');
  await expect(
    client.generate(
      {
        ...input,
        guarantee: { ...bound, timeoutMs: 150 },
        maxOutputBytes: 65_536,
      },
      new AbortController().signal,
    ),
  ).rejects.toBeDefined();
  const { pid, cwd } = JSON.parse(readFileSync(log, 'utf8'));
  expect(() => process.kill(pid, 0)).toThrow();
  expect(existsSync(cwd)).toBe(false);
});

it('kills the actual CLI when cancelled by its caller', async () => {
  const { client, log } = setup('hang');
  const controller = new AbortController();
  const work = client.generate(
    { ...input, guarantee: bound, maxOutputBytes: 65_536 },
    controller.signal,
  );
  const assertion = expect(work).rejects.toBeDefined();
  await vi.waitFor(() => expect(existsSync(log)).toBe(true), { interval: 5 });
  controller.abort();
  await assertion;
  const { pid, cwd } = JSON.parse(readFileSync(log, 'utf8'));
  expect(() => process.kill(pid, 0)).toThrow();
  expect(existsSync(cwd)).toBe(false);
});

it('preserves paid envelope measurements when result JSON is malformed', async () => {
  const { client } = setup('malformed');
  await expect(
    client.generate(
      { ...input, guarantee: bound, maxOutputBytes: 65_536 },
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({
    code: 'improvements.generation_output_invalid',
    cause: { cost: 0.01, tokens: 30 },
  });
});

it.each(['runtime', 'environment'] as const)(
  'refuses a custom %s command even if it advertises a reviewed version',
  (source) => {
    const { command, log } = setup();
    const config = {
      load: () => ({
        runtimes: {
          claude: {
            command: source === 'runtime' ? command : 'claude',
            args: [],
            env: {},
          },
        },
      }),
    } as unknown as ConfigService;
    const agents = {
      environment: source === 'environment' ? { AIP_CLAUDE_BIN: command } : {},
      isEnabled: () => true,
      commandFor: () => command,
    } as unknown as AgentsService;
    expect(improvementGenerator(config, agents).guarantee(input).guaranteed).toBe(false);
    expect(existsSync(log)).toBe(false);
  },
);

it('rejects a project PATH shadowing the trusted executable before paid dispatch', async () => {
  const { command, log } = setup();
  const trustedDirectory = command.slice(0, command.lastIndexOf('/'));
  const trusted = join(trustedDirectory, 'claude');
  writeFileSync(trusted, readFileSync(command));
  chmodSync(trusted, 0o755);
  const shadow = setup();
  const shadowDirectory = shadow.command.slice(0, shadow.command.lastIndexOf('/'));
  const shadowCommand = join(shadowDirectory, 'claude');
  writeFileSync(shadowCommand, readFileSync(shadow.command));
  chmodSync(shadowCommand, 0o755);
  const env: Record<string, string> = {};
  const config = {
    load: () => ({
      runtimes: {
        claude: {
          command: 'claude',
          args: [],
          env,
        },
      },
    }),
  } as unknown as ConfigService;
  const agents = {
    environment: { PATH: trustedDirectory },
    isEnabled: () => true,
    commandFor: () => shadowCommand,
  } as unknown as AgentsService;
  const client = improvementGenerator(config, agents);
  expect(client.guarantee(input).guaranteed).toBe(true);
  env.PATH = shadowDirectory;
  expect(client.guarantee(input).guaranteed).toBe(false);
  await expect(
    client.generate(
      { ...input, guarantee: bound, maxOutputBytes: 65536 },
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: 'improvements.budget_unbounded' });
  expect(existsSync(log)).toBe(false);
  expect(existsSync(shadow.log)).toBe(false);
});

it.each(['LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS', 'ANTHROPIC_API_KEY'])(
  'rejects project %s before even checking the native CLI version',
  async (key) => {
    const { command, log } = setup();
    const directory = command.slice(0, command.lastIndexOf('/'));
    const trusted = join(directory, 'claude');
    // Log every invocation, including --version, without inheriting a real CLI.
    writeFileSync(
      trusted,
      `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({args:process.argv.slice(2),env:process.env})+'\\n');\nconsole.log('2.1.285');\n`,
    );
    chmodSync(trusted, 0o755);
    const env: Record<string, string> = {};
    const config = {
      load: () => ({ runtimes: { claude: { command: 'claude', args: [], env } } }),
    } as unknown as ConfigService;
    const agents = {
      environment: {
        PATH: directory,
        HOME: directory,
        XDG_CONFIG_HOME: directory,
        XDG_STATE_HOME: directory,
      },
      isEnabled: () => true,
    } as unknown as AgentsService;
    const client = improvementGenerator(config, agents);
    expect(client.guarantee(input).guaranteed).toBe(true);
    expect(JSON.parse(readFileSync(log, 'utf8')).args).toEqual(['--version']);
    rmSync(log);
    env[key] = key === 'NODE_OPTIONS' ? '--require=/project/injected.cjs' : '/project/injected';
    expect(client.guarantee(input).guaranteed).toBe(false);
    await expect(
      client.generate(
        { ...input, guarantee: bound, maxOutputBytes: 65536 },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'improvements.budget_unbounded' });
    expect(existsSync(log)).toBe(false);
  },
);

it('limits the actual prompt while leaving the local frozen baseline out of the payload', async () => {
  const { client, log } = setup();
  const promptBytes = Buffer.byteLength(
    JSON.stringify({
      hypothesis: input.hypothesis,
      context: input.generationContext,
    }),
  );
  expect(() => client.guarantee({ ...input, maxInputBytes: promptBytes })).toThrow(
    'Generation prompt exceeds bounded limit',
  );
  await expect(
    client.generate(
      {
        ...input,
        generationContext: { additionalPrompt: 'x'.repeat(65_536) },
        guarantee: bound,
        maxOutputBytes: 65_536,
      },
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: 'improvements.generation_input' });
  expect(existsSync(log)).toBe(false);
  await expect(
    client.generate(
      {
        ...input,
        baseSnapshot: 'local-only'.repeat(10_000),
        guarantee: bound,
        maxOutputBytes: 65_536,
      },
      new AbortController().signal,
    ),
  ).resolves.toMatchObject({ cost: 0.01, tokens: 30 });
});
