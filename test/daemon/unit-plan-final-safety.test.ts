import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { planSourceRef } from '../../src/feature/runs/types/unit-plan/model.ts';
import { singleUnitScope, type Group, type RunState } from '../../src/feature/runs/types/index.ts';
import type { WorkerCheckResult } from '../../src/feature/runs/types/verification/worker.ts';
import { input, revision } from '../feature/runs/unit-plan.helpers.ts';
import { git, settle, startRun, until } from './harness.ts';
import { agentCalls, codeCalls } from './implementation-continuation-helpers.ts';
import { controlledLaunch, writers } from './implementation-supervisor.ts';
import { executionFixture } from './managed-checks-execution.ts';
import {
  acceptWriter,
  chainConfig,
  chainScript,
  closeChain,
  current,
  heldStep,
  type ChainFixture,
} from './unit-plan-chain.helpers.ts';

vi.mock('../../src/feature/agents/services/supervisor.ts', async (original) => {
  const native = await original<typeof import('../../src/feature/agents/services/supervisor.ts')>();
  return {
    ...native,
    launchProcess: (...args: Parameters<typeof native.launchProcess>) =>
      controlledLaunch(native.launchProcess, ...args),
  };
});

async function fixture() {
  return executionFixture(chainConfig.replace('max: 5', 'max: 1'), null, {
    environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
    now: () => 1_000_000,
  });
}

function oneUnitPlan(state: RunState, group: Group) {
  const plan = revision(state);
  plan.sourceRef = planSourceRef(state.run.id, group.slug);
  plan.units = [{ ...plan.units[0]!, requirementRefs: [plan.sourceRef] }];
  return plan;
}

async function startSingle(f: ChainFixture) {
  const { h } = f;
  chainScript(h, ['first']);
  const { runId } = await startRun(h, {
    repository: h.repo,
    pipeline: 'feature',
    task: 'Independently verify the authenticated single-unit submission',
    unitPlan: { v: 1, stepId: 'code' },
    implementationContinuation: input().implementationContinuation,
  });
  const planner = await heldStep(h, runId, 'plan', 0);
  const { state, group } = current(h, runId);
  await h.call('report', {
    token: planner.workerToken,
    verdict: 'done',
    summary: 'One bounded unit and its independent final gate',
    plan: oneUnitPlan(state, group),
  });
  h.open('plan-0');
  return { runId, state, group };
}

async function finalFailed(f: ChainFixture, state: RunState, group: Group) {
  await until(
    'final failure and physical check cleanup',
    () =>
      group.unitPlan?.final?.status === 'failed' &&
      group.status === 'failed' &&
      !f.h.running.application.services.runs.checks.hasActive(state.run.id, group.slug),
  );
}

/** Unlike chain helpers, this resolves the actual group rather than groups[0]. */
async function acceptOtherGroup(f: ChainFixture, state: RunState, group: Group, index: number) {
  const { h } = f;
  await until(
    'second group writer session',
    () =>
      codeCalls(h).length > index &&
      group.attempts.at(-1)?.stepId === 'code' &&
      !!group.attempts.at(-1)?.sessionId,
  );
  const call = codeCalls(h)[index]!;
  await until('second group writer bytes', () => {
    const file = join(call.cwd, 'src/first.ts');
    return existsSync(file) && readFileSync(file, 'utf8') === 'export const first = 1;\n';
  });
  const attempt = group.attempts.at(-1)!;
  const scope = singleUnitScope(state, group, attempt)!;
  const execution = f.starts;
  const check = (await h.call('worker_check_request', {
    token: call.workerToken,
    singleUnit: scope,
    checkId: 'target',
  })) as WorkerCheckResult;
  await f.finish(execution, 0);
  await until(
    'second group target sealed and released',
    () =>
      state.verificationReceipts?.find((r) => r.id === check.receiptId)?.status === 'passed' &&
      !h.running.application.services.runs.checks.hasActive(state.run.id, group.slug),
  );
  await h.call('report', {
    token: call.workerToken,
    singleUnit: scope,
    verdict: 'done',
    summary: 'Second group unit',
    implementation: {
      files: ['src/first.ts'],
      resolutions: [],
      checks: [{ receiptId: check.receiptId }],
    },
  });
  h.open(`code-${index}`);
  const writer = writers.filter((w) => w.cwd === call.cwd).at(-1)!;
  await until('second writer CLI exit', () => writer.cliExited);
  await writer.proveExit();
  await until('second group atomic handoff', () => group.unitPlan?.units[0]?.status === 'accepted');
}

describe('unit-plan final safety through real daemon services', () => {
  it('keeps the authenticated submission across a final-process restart and retries only the gate', async () => {
    const f = await fixture();
    const { h } = f;
    try {
      const { runId } = await startSingle(f);
      await acceptWriter(f, runId, 0);
      await until('final before restart', () => f.starts === 2);
      const before = current(h, runId);
      const accepted = structuredClone(before.group.unitPlan!.units);
      const receipt = before.state.verificationReceipts!.at(-1)!;
      await h.restart();
      const restored = current(h, runId);
      expect(restored.group.unitPlan!.units).toEqual(accepted);
      expect(restored.group.unitPlan!.final!.status).toBe('failed');
      expect(restored.state.verificationReceipts!.find((r) => r.id === receipt.id)?.status).toBe(
        'interrupted',
      );
      await h.call('retry', { runId, group: restored.group.slug });
      await f.finish(2, 0);
      await heldStep(h, runId, 'review', 0);
      expect(current(h, runId).group.unitPlan!.final!.status).toBe('passed');
      expect(current(h, runId).group.unitPlan!.final!.receiptIds).not.toContain(receipt.id);
      expect(codeCalls(h)).toHaveLength(1);
    } finally {
      await closeChain(h);
    }
  }, 30_000);

  it('R1: first final in B never reruns the failed final of A with the same seq/check ID', async () => {
    const f = await fixture();
    const { h } = f;
    try {
      h.script({
        'plan@A': [{ waitFor: h.gate('plan-0'), noReport: true }],
        'plan@B': [{ waitFor: h.gate('plan-1'), noReport: true }],
        'code@A': [
          {
            waitFor: h.gate('code-0'),
            noReport: true,
            write: { 'src/first.ts': 'export const first = 1;\n' },
            usage: [{ input: 10, output: 2 }],
          },
        ],
        'code@B': [
          {
            waitFor: h.gate('code-1'),
            noReport: true,
            write: { 'src/first.ts': 'export const first = 1;\n' },
            usage: [{ input: 10, output: 2 }],
          },
        ],
        review: [{ waitFor: h.gate('review-0'), noReport: true }],
      });
      const { runId } = await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        groups: [
          { title: 'A', task: 'First unit A' },
          { title: 'B', task: 'First unit B' },
        ],
        unitPlan: { v: 1, stepId: 'code' },
        implementationContinuation: input().implementationContinuation,
      });
      const { state, group: a } = current(h, runId);
      const planner = await heldStep(h, runId, 'plan', 0);
      await h.call('report', {
        token: planner.workerToken,
        verdict: 'done',
        summary: 'A plan',
        plan: oneUnitPlan(state, a),
      });
      h.open('plan-0');
      await acceptWriter(f, runId, 0);
      await f.finish(1, 1);
      await finalFailed(f, state, a);
      const failed = state.verificationReceipts!.find(
        (r) => r.groupId === a.slug && r.scope === 'final',
      )!;
      expect(failed.status).toBe('failed');
      const b = state.groups[1]!;
      await until(
        'B planner session',
        () =>
          agentCalls(h).filter((c) => c.step === 'plan').length === 2 &&
          b.attempts.at(-1)?.stepId === 'plan' &&
          !!b.attempts.at(-1)?.sessionId,
      );
      await h.call('report', {
        token: agentCalls(h).filter((c) => c.step === 'plan')[1]!.workerToken,
        verdict: 'done',
        summary: 'B plan',
        plan: oneUnitPlan(state, b),
      });
      h.open('plan-1');
      await acceptOtherGroup(f, state, b, 1);
      await until('B independent first final executable', () => f.starts === 4);
      const firstB = state.verificationReceipts!.find(
        (r) => r.groupId === b.slug && r.scope === 'final',
      )!;
      expect(firstB).toMatchObject({
        attemptSeq: failed.attemptSeq,
        checkId: failed.checkId,
        status: 'running',
      });
      expect(firstB.managed?.rerun).toBeUndefined();
      expect(firstB.managed?.ordinal).toBe(2); // B's own target, then its first final.
      await f.finish(3, 0);
      await until('B final passed', () => b.unitPlan?.final?.status === 'passed');
      expect(a.unitPlan!.final!.status).toBe('failed');
    } finally {
      await closeChain(h);
    }
  }, 30_000);

  it.each(['unstaged', 'staged'] as const)(
    'R5: %s mutation after atomic ack cannot become fresh final evidence, including retry',
    async (mode) => {
      const f = await fixture();
      const { h } = f;
      let mutated = false;
      const native = f.execution.supports.bind(f.execution);
      const supports = vi.spyOn(f.execution, 'supports').mockImplementation(async (...args) => {
        const [state, group, , definition] = args;
        if (definition.scope === 'final' && !mutated) {
          const ack = group.unitPlan!.units[0]!.handoff!.submission;
          expect(ack).toBeDefined();
          expect(group.attempts.at(-1)!.report?.handoff).toBe('accepted');
          const tree = codeCalls(h)[0]!.cwd;
          expect(git(tree, 'rev-parse', 'HEAD')).toBe(ack!.head);
          writeFileSync(join(tree, 'src/first.ts'), 'export const first = 999;\n');
          if (mode === 'staged') {
            const blob = git(tree, 'hash-object', '-w', 'src/first.ts');
            git(tree, 'update-index', '--cacheinfo', `100644,${blob},src/first.ts`);
          }
          mutated = true;
        }
        return native(...args);
      });
      try {
        const { runId, state, group } = await startSingle(f);
        await acceptWriter(f, runId, 0);
        await finalFailed(f, state, group);
        expect(mutated).toBe(true);
        expect(f.starts).toBe(1); // Only the pre-ack target actually executed.
        expect(state.verificationReceipts!.filter((r) => r.scope === 'final')).toHaveLength(0);
        const handoff = structuredClone(group.unitPlan!.units[0]!.handoff);
        await h.call('retry', { runId, group: group.slug });
        await finalFailed(f, state, group);
        await settle(h);
        expect(group.unitPlan!.units[0]!.handoff).toEqual(handoff);
        expect(f.starts).toBe(1);
        expect(state.verificationReceipts!.filter((r) => r.scope === 'final')).toHaveLength(0);
        expect(agentCalls(h).some((c) => c.step === 'review')).toBe(false);
      } finally {
        supports.mockRestore();
        await closeChain(h);
      }
    },
    30_000,
  );

  it.each(['direct', 'ipc'] as const)(
    'R10: %s paused retry starts exactly one final only after hold release',
    async (mode) => {
      const f = await fixture();
      const { h } = f;
      try {
        const { runId, state, group } = await startSingle(f);
        await acceptWriter(f, runId, 0);
        await until('running final before pause', () => f.starts === 2);
        const runs = h.running.application.services.runs;
        await runs.engine.serial(() => runs.engine.apply(state, { kind: 'hold', hold: 'paused' }));
        await finalFailed(f, state, group);
        const before = structuredClone(group.unitPlan);
        const receipts = structuredClone(state.verificationReceipts);
        const starts = f.starts;
        if (mode === 'direct') {
          await runs.engine.serial(() =>
            runs.engine.apply(state, { kind: 'retry', group: group.slug }),
          );
          await settle(h);
          expect(state.run.hold).toBe('paused');
          expect(group.status).toBe('queued');
          expect(group.unitPlan!.final!.status).toBe('pending');
          expect(group.unitPlan!.final!.attempt).toBe(before!.final!.attempt);
          expect(group.unitPlan!.final!.spentMs).toBe(before!.final!.spentMs);
          expect(group.unitPlan!.finalSpentMs).toBe(before!.finalSpentMs);
          expect(group.unitPlan!.assignments).toEqual(before!.assignments);
          expect(state.verificationReceipts).toEqual(receipts);
          expect(f.starts).toBe(starts);
          await runs.engine.serial(() => runs.engine.apply(state, { kind: 'hold', hold: null }));
        } else {
          // IPC retry releases the hold itself; hold is not a retry IPC parameter.
          await h.call('retry', { runId, group: group.slug });
        }
        await until('one explicitly released final retry', () => f.starts === starts + 1);
        expect(state.run.hold).toBeNull();
        expect(group.unitPlan!.final!.attempt).toBe(before!.final!.attempt + 1);
        await f.finish(starts, 0);
        await heldStep(h, runId, 'review', 0);
        await settle(h);
        const finals = state.verificationReceipts!.filter((r) => r.scope === 'final');
        expect(finals).toHaveLength(2);
        expect(finals[1]).toMatchObject({
          status: 'passed',
          managed: { rerun: { previousId: finals[0]!.id } },
        });
        expect(group.unitPlan!.final!.status).toBe('passed');
        expect(f.starts).toBe(starts + 1);
        expect(codeCalls(h)).toHaveLength(1);
      } finally {
        await closeChain(h);
      }
    },
    30_000,
  );
});
