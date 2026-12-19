import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { startDaemon } from '../../src/app/index.ts';
import { singleUnitScope, type ObservationsView } from '../../src/feature/runs/types/index.ts';
import { finding } from '../feature/runs/review/helpers.ts';
import { writeLevelDirectory } from '../fixtures/config.ts';
import { settle, startRun, until } from './harness.ts';
import {
  agentCalls,
  codeCalls,
  continuationConfig,
  descriptor,
  policy,
  writerFor,
} from './implementation-continuation-helpers.ts';
import { controlledLaunch } from './implementation-supervisor.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { escalationEnvironment } from './unit-escalation.helpers.ts';
import { closeChain, current, heldStep } from './unit-plan-chain.helpers.ts';

vi.mock('../../src/feature/agents/services/supervisor.ts', async (original) => {
  const native = await original<typeof import('../../src/feature/agents/services/supervisor.ts')>();
  return {
    ...native,
    launchProcess: (...args: Parameters<typeof native.launchProcess>) =>
      controlledLaunch(native.launchProcess, ...args),
  };
});

function providerConfig(
  runtime: 'opencode' | 'claude',
  commandFirst: boolean,
  sharedClaude: boolean,
) {
  const plain =
    runtime === 'opencode'
      ? '{ kind: cli, runtime: opencode, model_prefix: openai }'
      : '{ kind: cli, runtime: claude }';
  const command = plain.replace(' }', ', command: unused-fixture-command }');
  const access = commandFirst
    ? `${command}, ${plain}`
    : runtime === 'claude'
      ? plain
      : `${plain}, ${command}`;
  return `swarm:
  roles: { repair: { name: Repair } }
  providers:
    zai:
      name: Z.ai
      models: { repair: { model: strong } }
      access: [${access}]
    ${runtime === 'claude' ? 'openai' : 'other'}:
      name: Other
      access: [{ kind: cli, runtime: ${sharedClaude ? 'claude' : 'opencode'} }]
`;
}

const config = (runtime: 'opencode' | 'claude') =>
  continuationConfig
    .replace(
      '  specialists:',
      `  chains:
    repair: { name: Repair, mode: on_error, runtimes: [{ runtime: ${runtime}, provider: zai, model_role: repair }] }
  specialists:`,
    )
    .replace('runtime: opencode, model: openai/strong', 'runtime_chain: repair, permissions: full')
    .replace(
      'runtime: opencode, model: anthropic/sonnet',
      runtime === 'claude'
        ? 'runtime: claude, model: sonnet, permissions: edit, allow_commands: [npm test]'
        : 'runtime: opencode, model: anthropic/sonnet',
    )
    .replace('name: Reviewer,', 'name: Reviewer, runtime: claude,')
    .replace('required_checks: [npm run check]', 'required_checks: []');

describe('P.8 managed reviews across runtimes', () => {
  it.each([
    ['allowed', 'opencode', null, null, 1],
    ['command-first', 'opencode', null, 'does not support command overrides', 0],
    ['runtime-disabled', 'opencode', null, 'runtime disabled: opencode', 1],
    ['Claude unpinned', 'claude', null, null, 1],
    ['Claude matching pin', 'claude', 'zai', null, 1],
    ['shared Claude login', 'claude', 'zai', 'ambiguous Claude provider access', 0],
    ['live shared Claude login', 'claude', 'zai', 'ambiguous Claude provider access', 1],
    ['Claude foreign pin', 'claude', 'openai', 'no authorized route for provider openai', 0],
    ['command-first', 'claude', 'zai', 'does not support command overrides', 0],
    ['runtime-disabled', 'claude', 'zai', 'runtime disabled: claude', 1],
  ] as const)(
    'binds the writer runtime and exact model-role access (%s / %s)',
    async (scenario, runtime, pin, denial, admissions) => {
      const model = runtime === 'claude' ? 'strong' : 'openai/strong';
      const f = await executionFixture(config(runtime), null, {
        environment: escalationEnvironment,
        now: () => 1_000_000,
        runtime: {
          entry: [process.execPath, join(import.meta.dirname, '../../src/cli/main.ts')],
          startDaemon(options) {
            // Command overrides belong to global config, set before services read it.
            writeLevelDirectory(
              join(options.environment!.XDG_CONFIG_HOME!, 'aip'),
              providerConfig(
                runtime,
                scenario === 'command-first',
                scenario === 'shared Claude login',
              ),
            );
            return startDaemon(options);
          },
        },
      });
      const { h } = f;
      try {
        const held = (gate: string) => ({ waitFor: h.gate(gate), noReport: true });
        h.script({
          plan: [{}],
          code: Array.from({ length: 4 }, (_, i) => ({
            ...held(`code-${i}`),
            initBeforeWait: true,
            write: { 'form.ts': `export const revision = ${i};\n` },
            usage: [{ input: 3, output: 2 }],
          })),
          review: [held('review-0'), held('review-1'), held('review-2')],
        });
        const { runId } = await startRun(h, {
          repository: h.repo,
          pipeline: 'feature',
          task: 'Preserve the original form value',
          ...(pin ? { provider: pin } : {}),
          singleUnit: { ...descriptor, budgetMs: 100_000 },
          implementationContinuation: { ...policy, attemptTimeoutMs: 10_000, maxContinuations: 4 },
          progressObservations: { v: 1 },
          implementationProgress: { v: 1, mode: 'enforce' },
          unitEscalation: {
            v: 1,
            useReviewSpecialist: true,
            maxPerUnit: 1,
            maxPerStep: 1,
            returnPolicy: 'after_repair',
          },
        });
        const stable = finding();
        const other = finding('R2', {
          origin: 'regression',
          reason: 'Introduced by the second implementation',
        });
        for (let i = 0; i < 3; i++) {
          const call = await heldStep(h, runId, 'code', i);
          const { state, group, attempt } = current(h, runId);
          expect(call.mode).toBe(runtime);
          // Claude has a session ID before the process starts. Seeing the call is
          // not proof that the fake has applied its scripted edit yet.
          const edited = join(call.cwd, 'form.ts');
          await until(
            'held writer has made the edit and the daemon has observed its launch ID',
            () =>
              existsSync(edited) &&
              readFileSync(edited, 'utf8') === `export const revision = ${i};\n` &&
              group.singleUnit?.admissions.find((a) => a.attemptSeq === attempt.seq)
                ?.observedSessionId === call.sessionId,
          );
          await h.call('report', {
            token: call.workerToken,
            singleUnit: singleUnitScope(state, group, attempt),
            verdict: 'done',
            summary: 'Updated form implementation',
            implementation: {
              files: ['form.ts'],
              resolutions: (attempt.input.review?.findings ?? []).map(({ id }) => ({
                id,
                change: 'Preserve raw input',
                tests: 'Checked original form value',
              })),
              checks: [],
            },
          });
          h.open(`code-${i}`);
          await until('source CLI exited', () => writerFor(h, i).cliExited);
          await settle(h);
          expect(group.attempts.at(-1)?.seq).toBe(attempt.seq);
          await writerFor(h, i).proveExit();
          // Claude's held fake emits init only after releasing its gate.
          const reviewCalls = () =>
            agentCalls(h).filter((candidate) => candidate.step === 'review');
          await until('reviewer is held with its worker token', () => reviewCalls().length > i);
          const reviewer = reviewCalls()[i]!;
          expect(reviewer.mode).toBe('claude');
          if (i === 2 && scenario === 'runtime-disabled') {
            // The previous writer has exited. Only the live runtime veto changes.
            appendFileSync(
              join(h.environment.XDG_CONFIG_HOME!, 'aip', 'settings.yaml'),
              `\nruntimes:\n  ${runtime}: { enabled: false }\n`,
            );
          }
          if (i === 2 && scenario === 'live shared Claude login') {
            // The saved decision can still select its unique frozen route. The
            // live guard must veto the newly ambiguous account before spawn.
            writeFileSync(
              join(h.environment.XDG_CONFIG_HOME!, 'aip', 'providers', 'openai.yaml'),
              'name: OpenAI\naccess: [{ kind: cli, runtime: claude }]\n',
            );
          }
          await h.call('report', {
            token: reviewer.workerToken,
            verdict: 'rejected',
            summary: 'R1 remains open',
            feedback: 'Preserve the original form value; R1 remains open.',
            review: {
              findings: i === 1 ? [stable, other] : [stable],
              resolved:
                i === 2 ? [{ id: other.id, evidence: 'Independently verified R2 closure' }] : [],
            },
          });
          h.open(`review-${i}`);
        }
        const { group } = current(h, runId);
        const reviews = group.attempts.filter((a) => a.stepId === 'review');
        const source = reviews[2]!;
        const owner = group.attempts.filter((a) => a.stepId === 'code')[2]!;
        const read = () =>
          h.call('run_observations', {
            runId,
            group: group.slug,
            attempt: source.seq,
          }) as Promise<ObservationsView>;
        if (denial) {
          await until('the configured assignment is denied', () => group.status === 'needs_human');
          const observed = await read();
          expect(source.progressDecision?.budget?.reason).toContain(denial);
          expect(observed.decision).toMatchObject({
            disposition: 'human_only',
            budget: { reason: source.progressDecision?.budget?.reason },
          });
          expect(observed.escalation).toMatchObject({
            ...(scenario === 'live shared Claude login'
              ? { requestedModel: model, requestedProvider: 'zai' }
              : {}),
            actualModel: null,
            actualProvider: null,
            reason: source.progressDecision?.budget?.reason,
            budgetDelta: { attempts: admissions, tokens: 0, timeMs: 0 },
          });
          const operator = await h.group(runId, group.slug);
          expect(operator.question).toContain(denial);
          expect(JSON.stringify([observed, operator.question])).not.toContain(
            'unused-fixture-command',
          );
          await settle(h);
          expect(codeCalls(h)).toHaveLength(3);
          expect(readFileSync(join(codeCalls(h)[2]!.cwd, 'form.ts'), 'utf8')).toBe(
            'export const revision = 2;\n',
          );
        } else {
          const repair = await heldStep(h, runId, 'code', 3);
          const target = current(h, runId).attempt;
          expect(repair).toMatchObject({ mode: runtime, resume: null });
          const modelFlag = runtime === 'claude' ? '--model' : '-m';
          expect(repair.args).toContain(modelFlag);
          expect(repair.args[repair.args.indexOf(modelFlag) + 1]).toBe(model);
          const writer = codeCalls(h)[2]!;
          expect(repair.workerToken).not.toBe(writer.workerToken);
          if (runtime === 'claude') {
            const option = (flag: string) => repair.args[repair.args.indexOf(flag) + 1];
            const tools = repair.args.slice(
              repair.args.indexOf('--allowedTools') + 1,
              repair.args.indexOf('--disallowedTools'),
            );
            expect(repair.args).toContain('--session-id');
            expect(option('--session-id')).not.toBe(writer.sessionId);
            expect(option('--permission-mode')).toBe('default');
            expect(option('--setting-sources')).toBe('');
            expect(option('--tools')?.split(',')).not.toContain('WebFetch');
            expect(repair.args).toContain('--strict-mcp-config');
            expect(repair.args).not.toContain('--dangerously-skip-permissions');
            expect(tools.filter((tool) => tool.startsWith('Bash'))).toEqual(['Bash(npm test)']);
          }
          expect(target.input.review?.progressRecovery?.sourceSeq).toBe(source.seq);
          expect(source.progressDecision?.escalation?.scope.attemptSeq).toBe(owner.seq);
          expect(target.input.continuationEnvelope?.provenance.mode).toBe('full');
          await until(
            'actual repair route is projected',
            async () => (await read()).escalation?.actualModel === model,
          );
          expect((await read()).escalation).toMatchObject({
            requestedModel: model,
            requestedProvider: 'zai',
            actualModel: model,
            actualProvider: 'zai',
            reason: expect.any(String),
            budgetDelta: { attempts: 1, tokens: null, timeMs: null },
          });
          expect(group.singleUnit?.admissions.filter((a) => a.escalation)).toHaveLength(1);
          expect(codeCalls(h)).toHaveLength(4);
        }
        expect((await read()).decision).toMatchObject({
          class: 'repeated-error',
          refs: reviews.map((a) => `attempt:${a.seq}`),
        });
        expect(current(h, runId).state.run.provider).toBe(pin);
      } finally {
        await closeChain(h);
      }
    },
    60_000,
  );
});
