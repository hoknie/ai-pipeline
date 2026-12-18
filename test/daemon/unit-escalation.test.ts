import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ObservationsView } from '../../src/feature/runs/types/index.ts';
import { copyTemplateRepo } from '../fixtures/template-repo.ts';
import { settle, startRun, until, type Harness } from './harness.ts';
import {
  agentCalls,
  codeCalls,
  writerFor,
  type FakeCall,
} from './implementation-continuation-helpers.ts';
import { controlledLaunch } from './implementation-supervisor.ts';
import { executionFixture } from './managed-checks-execution.ts';
import {
  acceptWriter,
  closeChain,
  current,
  heldStep,
  type ChainFixture,
} from './unit-plan-chain.helpers.ts';
import {
  escalationConfig,
  failSecondUnit,
  startPlan,
  task,
  waitForOpenStep,
} from './unit-escalation.helpers.ts';

vi.mock('../../src/feature/agents/services/supervisor.ts', async (original) => {
  const native = await original<typeof import('../../src/feature/agents/services/supervisor.ts')>();
  return {
    ...native,
    launchProcess: (...args: Parameters<typeof native.launchProcess>) =>
      controlledLaunch(native.launchProcess, ...args),
  };
});

function model(call: FakeCall) {
  expect(call.mode).toBe('opencode');
  expect(call.args).toContain('-m');
  return call.args[call.args.indexOf('-m') + 1];
}

const heldProvider = 'fixture-held';
const sequenceConfig = escalationConfig
  .replace(
    '  chains:',
    `    ${heldProvider}: { name: Held, access: [{ kind: cli, runtime: claude }, { kind: cli, runtime: opencode, model_prefix: limited }] }\n  chains:`,
  )
  .replace(
    '  specialists:',
    `    meter: { name: Meter, mode: by_provider, runtimes: [{ runtime: claude, provider: ${heldProvider}, model: sonnet }] }\n  specialists:`,
  )
  .replace(
    '  pipelines:',
    `    first-repair: { name: First repair, runtime: opencode, model: limited/repair, permissions: full }\n    meter: { name: Meter, runtime_chain: meter }\n  pipelines:\n    meter:\n      steps: [{ id: probe, specialist: meter }]`,
  )
  .replace(
    'runtime_chain: repair, permissions: full',
    'runtime: opencode, model: openai/strong, permissions: full',
  );

async function holdFirstProvider(h: Harness, untilMs: number) {
  const repository = join(h.repo, '..', 'meter-repo');
  copyTemplateRepo(repository, sequenceConfig);
  h.script({ probe: [{ usageLimit: { resetsAt: untilMs / 1000 } }] });
  const { runId } = await startRun(h, {
    repository,
    pipeline: 'meter',
    groups: [{ title: 'Provider meter', task: 'Establish a provider-specific usage limit' }],
    provider: heldProvider,
  });
  await until('the separate metering fake exits', () => {
    const { attempt } = current(h, runId);
    return attempt?.finishedAt != null;
  });
  expect(current(h, runId).attempt).toMatchObject({
    provider: heldProvider,
    reason: { kind: 'usage_limit', resetsAt: untilMs },
  });
  expect(agentCalls(h).filter((call) => call.step === 'probe')).toMatchObject([{ mode: 'claude' }]);
}

async function failedWriter(
  f: ChainFixture,
  pin: boolean,
  beforeCliExit?: () => void,
  partialUsageAt?: number,
  candidates?: string[],
) {
  const { h } = f;
  const runId = await startPlan(f, pin, partialUsageAt, candidates);
  await acceptWriter(f, runId, 0);
  if (partialUsageAt === 1) await waitForOpenStep(f, runId, 1);
  const { group } = current(h, runId);
  const neighbor = structuredClone(group.unitPlan!.units[0]);
  const source = await failSecondUnit(f, runId);
  const read = (seq = source.attempt.seq) =>
    h.call('run_observations', {
      runId,
      group: group.slug,
      attempt: seq,
    }) as Promise<ObservationsView>;
  const writer = writerFor(h, 1);
  await until('repeated error stops source writer', () => writer.stopped);
  expect((await read()).decision).toMatchObject({
    class: 'repeated-error',
    refs: ['receipt:1', 'receipt:2', 'receipt:3'],
  });
  beforeCliExit?.();
  writer.allowExit();
  await until(
    'source CLI exit recorded without external tree proof',
    () => !!group.singleUnit!.admissions.at(-1)?.pendingExit,
  );
  await settle(h);
  expect(group.rejections).toEqual({});
  expect(codeCalls(h).map(model)).toEqual(['anthropic/sonnet', 'anthropic/sonnet']);
  expect(group.singleUnit!.admissions).toHaveLength(2);
  expect((await read()).escalation).toMatchObject({
    actualModel: null,
    budgetDelta: { attempts: 0, tokens: 0, timeMs: 0 },
  });
  return { ...source, runId, read, neighbor, writer };
}

describe('unit-scoped escalation through the worker MCP and daemon', () => {
  it.each([1, 2])(
    'does not authorize another writer after partial usage on writer %i',
    async (index) => {
      const f = await executionFixture(escalationConfig, null, {
        environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
        now: () => 1_000_000,
      });
      try {
        const { group, writer, read, runId } = await failedWriter(f, false, undefined, index);
        await writer.proveExit();
        if (index === 2) {
          await waitForOpenStep(f, runId, 2);
          await acceptWriter(f, runId, 2);
        }
        await until(
          'unknown usage blocks the next paid call',
          () => group.status === 'needs_human',
        );
        await settle(f.h);
        expect(group.singleUnit!.continuation?.stopReason).toBe('tokens_unknown');
        expect(codeCalls(f.h)).toHaveLength(index + 1);
        expect(group.singleUnit!.admissions[index]).toMatchObject({
          runtimeExited: true,
          tokenUsageKnown: false,
        });
        const paid = group.singleUnit!.admissions[index]!;
        expect((await read(paid.attemptSeq)).observations?.activity).toMatchObject({
          input_tokens: expect.any(Number),
          output_tokens: expect.any(Number),
        });
        expect((await read()).escalation?.budgetDelta).toMatchObject(
          index === 1 ? { attempts: 0, tokens: 0 } : { attempts: 1, tokens: null },
        );
      } finally {
        await closeChain(f.h);
      }
    },
    60_000,
  );

  it.each(['single chain', 'two direct candidates with the first provider held'] as const)(
    'admits one restricted repair after tree proof and returns the next unit to base (%s)',
    async (scenario) => {
      let now = 1_000_000;
      const sequence = scenario !== 'single chain';
      const f = await executionFixture(sequence ? sequenceConfig : escalationConfig, null, {
        environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
        now: () => now,
      });
      const { h } = f;
      try {
        // A separate repository queue must not mask the global provider hold. The hold
        // outlives the whole step budget, so waiting for it is not an acceptable choice.
        if (sequence) await holdFirstProvider(h, now + 3_600_000);
        const { runId, group, call, attempt, read, scope, receiptIds, neighbor, writer } =
          await failedWriter(
            f,
            false,
            () => {
              now += 3100;
            },
            undefined,
            sequence ? ['first-repair', 'strong'] : undefined,
          );
        const before = await read();
        expect(before.decision?.disposition).toBe('awaiting_exit');
        // Until proof, probing must not persist a route chosen without scheduler holds.
        expect(
          group.attempts.find((a) => a.seq === attempt.seq)?.progressDecision?.escalation
            ?.candidateIndex,
        ).toBeUndefined();
        expect(before.escalation).toMatchObject({
          requestedModel: null,
          actualModel: null,
        });
        expect(group.singleUnit!.spentMs).toBe(3100);
        expect(group.singleUnit!.continuation?.continuations).toBe(0);

        await writer.proveExit();
        const repair = await heldStep(h, runId, 'code', 2);
        const { state, attempt: repairAttempt } = current(h, runId);
        expect(state.run.provider).toBeNull();
        expect(repairAttempt.input.singleUnit).toMatchObject({
          unitId: scope.unitId,
          planRevision: scope.planRevision,
          unitRevision: scope.unitRevision,
          inputRev: scope.inputRev,
        });
        expect(repair.resume).toBeNull();
        expect(repair.home).not.toBe(call.home);
        expect(repair.workerToken).not.toBe(call.workerToken);
        expect(model(repair)).toBe('openai/strong');
        expect(repair.args).not.toContain('--auto');
        const config = JSON.parse(readFileSync(repair.configPath!, 'utf8'));
        const agent = repair.args[repair.args.indexOf('--agent') + 1]!;
        expect(config.agent[agent].permission).toMatchObject({
          edit: 'allow',
          bash: { '*': 'deny', 'git status': 'allow', 'git push*': 'deny' },
        });
        expect(config.mcp).toHaveProperty('aip');
        expect(config.mcp).not.toHaveProperty('extra');

        const line = `${repair.prompt}\n${repair.message}`
          .split('\n')
          .find((s) => s.startsWith('{"version":1,"provenance":'));
        expect(line, 'P.3 envelope received by the new CLI').toBeDefined();
        const envelope = JSON.parse(line!);
        expect(envelope.provenance).toMatchObject({ mode: 'full', run: runId, group: group.slug });
        expect(envelope.records).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ kind: 'requirements', value: task }),
            expect.objectContaining({
              kind: 'cursor',
              value: expect.objectContaining({ currentUnit: 'second' }),
            }),
            expect.objectContaining({
              kind: 'review',
              value: expect.objectContaining({
                role: 'implementation',
                progressRecovery: expect.objectContaining({
                  sourceSeq: attempt.seq,
                  decisionId: before.decision!.id,
                  refs: ['receipt:1', 'receipt:2', 'receipt:3'],
                }),
              }),
            }),
          ]),
        );
        expect(envelope.facts.checks).toContainEqual(
          expect.objectContaining({
            receiptId: receiptIds.at(-1),
            checkId: 'target',
            outcome: 'failed',
            exitCode: 1,
            scope: expect.objectContaining({ attemptSeq: attempt.seq, unitId: 'second' }),
            summary: expect.stringContaining('stderr: failure detail'),
          }),
        );
        expect(group.singleUnit!.continuation?.continuations).toBe(1);
        await until(
          'actual repair launch published to observations',
          async () => (await read()).escalation?.actualModel === 'openai/strong',
        );
        expect(attempt.progressDecision?.escalation).toMatchObject({
          candidateIndex: sequence ? 1 : 0,
          specialist: 'strong',
        });
        await settle(h);
        expect(codeCalls(h).map(model)).toEqual([
          'anthropic/sonnet',
          'anthropic/sonnet',
          'openai/strong',
        ]);
        expect((await read()).escalation).toMatchObject({
          requestedModel: 'openai/strong',
          requestedProvider: 'premium',
          actualModel: 'openai/strong',
          actualProvider: 'premium',
          budgetDelta: { attempts: 1, tokens: null, timeMs: null },
        });

        now += 1700;
        await acceptWriter(f, runId, 2);
        await heldStep(h, runId, 'code', 3);
        expect(codeCalls(h).map(model)).toEqual([
          'anthropic/sonnet',
          'anthropic/sonnet',
          'openai/strong',
          'anthropic/sonnet',
        ]);
        expect(group.unitPlan!.units[0]).toEqual(neighbor);
        expect(readFileSync(join(call.cwd, 'src/first.ts'), 'utf8')).toBe(
          'export const first = 1;\n',
        );
        expect(group.singleUnit!.unitId).toBe('third');
        expect(group.singleUnit!.continuation?.continuations).toBe(0);
        expect(group.singleUnit!.admissions.filter((a) => a.escalation)).toHaveLength(1);
        expect(group.singleUnit!.spentMs).toBe(4800);
        expect((await read(current(h, runId).attempt.seq)).escalation).toBeUndefined();
        const paid = (await read()).escalation;
        expect(paid).toMatchObject({
          actualModel: 'openai/strong',
          actualProvider: 'premium',
          // Repair alone emitted 12 + 4 live tokens, then the fake CLI's terminal 50 + 10.
          budgetDelta: { attempts: 1, tokens: 76, timeMs: 1700 },
        });
        expect((await read(repairAttempt.seq)).escalation).toEqual(paid);
      } finally {
        await closeChain(h);
      }
    },
    60_000,
  );

  it('keeps the provider pin when no candidate route matches and charges nothing', async () => {
    const f = await executionFixture(escalationConfig, null, {
      environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
      now: () => 1_000_000,
    });
    try {
      const { group, read, writer, neighbor } = await failedWriter(f, true);
      await writer.proveExit();
      await until('pinned route refused', () => group.status === 'needs_human');
      await settle(f.h);
      const denied = await read();
      expect(denied.decision?.disposition).toBe('human_only');
      expect(denied.escalation).toMatchObject({
        reason: expect.stringMatching(/provider.*base/i),
        requestedProvider: 'base',
        actualProvider: null,
        actualModel: null,
        budgetDelta: { attempts: 0, tokens: 0, timeMs: 0 },
      });
      expect(agentCalls(f.h).map((c) => c.step)).toEqual(['plan', 'code', 'code']);
      expect(group.singleUnit!.continuation?.continuations).toBe(0);
      expect(group.unitPlan!.units[0]).toEqual(neighbor);
    } finally {
      await closeChain(f.h);
    }
  }, 60_000);
});
