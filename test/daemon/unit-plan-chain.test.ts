import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { input, revision } from '../feature/runs/unit-plan.helpers.ts';
import { finding } from '../feature/runs/review/helpers.ts';
import { settle, startRun, until } from './harness.ts';
import { agentCalls, codeCalls } from './implementation-continuation-helpers.ts';
import { controlledLaunch } from './implementation-supervisor.ts';
import { executionFixture } from './managed-checks-execution.ts';
import {
  acceptWriter,
  assertSingleWriter,
  chainConfig,
  chainScript,
  closeChain,
  current,
  deliveredFile,
  heldStep,
  restartBoundary,
} from './unit-plan-chain.helpers.ts';
import { singleUnitScope } from '../../src/feature/runs/types/index.ts';

vi.mock('../../src/feature/agents/services/supervisor.ts', async (original) => {
  const native = await original<typeof import('../../src/feature/agents/services/supervisor.ts')>();
  return {
    ...native,
    launchProcess: (...args: Parameters<typeof native.launchProcess>) =>
      controlledLaunch(native.launchProcess, ...args),
  };
});

describe('unit-plan chain through real daemon services and controlled fake runtimes', () => {
  it('fences B and persists A→B→C across writer-free A/B and B/C restarts before the final review', async () => {
    const f = await executionFixture(chainConfig, null, {
      environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
      now: () => 1_000_000,
    });
    const { h } = f;
    try {
      chainScript(h);
      const { runId } = await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        task: 'Implement A, then B, then C with separately verified handoffs',
        unitPlan: { v: 1, stepId: 'code' },
        implementationContinuation: input().implementationContinuation,
      });
      const planner = await heldStep(h, runId, 'plan', 0);
      const groupId = current(h, runId).group.slug;
      const originalPlan = revision(current(h, runId).state);
      await h.call('report', {
        token: planner.workerToken,
        verdict: 'done',
        summary: 'Three dependent independently verified units',
        plan: originalPlan,
      });
      expect(current(h, runId).group.unitPlan).toBeUndefined();
      h.open('plan-0');

      const first = await acceptWriter(f, runId, 0, true);
      await restartBoundary(h, runId, 1);
      const second = await heldStep(h, runId, 'code', 1);
      let snapshot = current(h, runId);
      expect(snapshot.group.unitPlan!.cursor).toBe(1);
      expect(snapshot.group.singleUnit!.unitId).toBe('second');
      expect(snapshot.group.unitPlan!.units.map((unit) => unit.status)).toEqual([
        'accepted',
        'active',
        'planned',
      ]);
      // A passed target is real evidence, but it cannot certify B's different assignment.
      await expect(
        h.call('report', {
          token: second.workerToken,
          singleUnit: singleUnitScope(snapshot.state, snapshot.group, snapshot.attempt),
          verdict: 'done',
          summary: 'B tries to reuse A evidence',
          implementation: {
            files: ['src/second.ts'],
            resolutions: [],
            checks: [{ receiptId: first.receiptId }],
          },
        }),
      ).rejects.toThrow();
      await settle(h);
      expect(snapshot.group.unitPlan!.cursor).toBe(1);
      expect(snapshot.attempt.report).toBeNull();
      expect(codeCalls(h)).toHaveLength(2);
      expect(agentCalls(h).some((call) => call.step === 'review' || call.step === 'qa')).toBe(
        false,
      );
      expect(existsSync(join(h.repo, 'src/first.ts'))).toBe(false);
      assertSingleWriter(h, runId);

      await acceptWriter(f, runId, 1, true);
      await restartBoundary(h, runId, 2);
      await heldStep(h, runId, 'code', 2);
      expect(current(h, runId).group.unitPlan!.cursor).toBe(2);
      await acceptWriter(f, runId, 2);
      await until('writer-free independent final starts', () => f.starts === 4);
      snapshot = current(h, runId);
      expect(snapshot.group.unitPlan!.cursor).toBe(3);
      expect(snapshot.group.unitPlan!.units.every((unit) => unit.status === 'accepted')).toBe(true);
      expect(snapshot.group.unitPlan!.final?.status).toBe('running');
      expect(snapshot.group.unitPlan!.assignments.map((unit) => unit.unitId)).toEqual([
        'first',
        'second',
        'third',
      ]);
      expect(
        snapshot.group.unitPlan!.assignments.every((unit) =>
          unit.admissions.every((admission) => admission.exited && admission.runtimeExited),
        ),
      ).toBe(true);
      const accepted = structuredClone(snapshot.group.unitPlan!.units);
      await expect(h.call('apply', { runId })).rejects.toThrow();
      expect(agentCalls(h).filter((call) => call.step === 'review')).toHaveLength(0);
      await f.finish(3, 0);
      await heldStep(h, runId, 'review', 0);
      snapshot = current(h, runId);
      expect(snapshot.group.unitPlan!.units).toEqual(accepted);
      expect(snapshot.group.unitPlan!.final?.status).toBe('passed');
      expect(codeCalls(h)).toHaveLength(3);
      expect(snapshot.attempt.input.review!.implementation!.files).toEqual([
        'src/first.ts',
        'src/second.ts',
        'src/third.ts',
      ]);

      await expect(h.call('apply', { runId })).rejects.toThrow();
      expect(existsSync(join(h.repo, 'src/first.ts'))).toBe(false);
      expect(codeCalls(h)).toHaveLength(3);
      expect(new Set(codeCalls(h).map((call) => call.cwd)).size).toBe(1);
      expect(current(h, runId).state.run.id).toBe(runId);
      expect(current(h, runId).group.slug).toBe(groupId);
      assertSingleWriter(h, runId);
    } finally {
      await closeChain(h);
    }
  }, 60_000);

  it('delivers all three accepted units together only after independent final, review and QA', async () => {
    const f = await executionFixture(chainConfig, null, {
      environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
      now: () => 1_000_000,
    });
    const { h } = f;
    try {
      chainScript(h);
      const { runId } = await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        task: 'Deliver three verified units together',
        unitPlan: { v: 1, stepId: 'code' },
        implementationContinuation: input().implementationContinuation,
      });
      const planner = await heldStep(h, runId, 'plan', 0);
      await h.call('report', {
        token: planner.workerToken,
        verdict: 'done',
        summary: 'Three units',
        plan: revision(current(h, runId).state),
      });
      h.open('plan-0');
      for (let index = 0; index < 3; index++) {
        await acceptWriter(f, runId, index);
        await expect(h.call('apply', { runId })).rejects.toThrow();
      }
      await f.finish(3, 0);
      const reviewer = await heldStep(h, runId, 'review', 0);
      await expect(h.call('apply', { runId })).rejects.toThrow();
      await h.call('report', {
        token: reviewer.workerToken,
        verdict: 'done',
        summary: 'Review accepts the complete chain',
        review: { findings: [], resolved: [] },
      });
      h.open('review-0');
      const qa = await heldStep(h, runId, 'qa', 0);
      await expect(h.call('apply', { runId })).rejects.toThrow();
      await h.call('report', {
        token: qa.workerToken,
        verdict: 'done',
        summary: 'QA accepts all three units',
      });
      h.open('qa-0');
      await h.waitFor(runId, (view) => view.groups[0]?.status === 'merged');
      expect(existsSync(join(h.repo, 'src/first.ts'))).toBe(false);
      await h.call('apply', { runId });
      expect(deliveredFile(h, 'first')).toBe('export const first = 1;\n');
      expect(deliveredFile(h, 'second')).toBe('export const second = 2;\n');
      expect(deliveredFile(h, 'third')).toBe('export const third = 3;\n');
      expect(codeCalls(h)).toHaveLength(3);
      assertSingleWriter(h, runId);
    } finally {
      await closeChain(h);
    }
  }, 60_000);

  it.each([
    {
      scenario:
        'replans a late finding on first A rather than last C by CAS and invalidates both stable IDs',
      units: ['first', 'third'],
      completeRepair: false,
    },
    {
      scenario:
        'repairs a reviewed A through fresh final verification, review closure, QA and delivery',
      units: ['first'],
      completeRepair: true,
    },
  ])(
    '$scenario',
    async ({ units, completeRepair }) => {
      const f = await executionFixture(chainConfig, null, {
        environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
        now: () => 1_000_000,
      });
      const { h } = f;
      try {
        chainScript(h, units);
        const { runId } = await startRun(h, {
          repository: h.repo,
          pipeline: 'feature',
          task: completeRepair
            ? 'Implement A and complete the reviewed repair lifecycle'
            : 'Implement A then C and independently review the composed result',
          unitPlan: { v: 1, stepId: 'code' },
          implementationContinuation: input().implementationContinuation,
        });
        const planner = await heldStep(h, runId, 'plan', 0);
        const groupId = current(h, runId).group.slug;
        const originalPlan = revision(current(h, runId).state);
        originalPlan.units = completeRepair
          ? [originalPlan.units[0]!]
          : [originalPlan.units[0]!, { ...originalPlan.units[2]!, dependsOn: ['first'] }];
        await h.call('report', {
          token: planner.workerToken,
          verdict: 'done',
          summary: 'Explicit stable units with independent final verification',
          plan: originalPlan,
        });
        h.open('plan-0');
        await acceptWriter(f, runId, 0);
        if (!completeRepair) await acceptWriter(f, runId, 1);
        await until('original independent final starts', () => f.starts === units.length + 1);
        await f.finish(units.length, 0);
        const reviewer = await heldStep(h, runId, 'review', 0);
        let snapshot = current(h, runId);
        const accepted = structuredClone(snapshot.group.unitPlan!.units);
        expect(snapshot.group.unitPlan!.final?.status).toBe('passed');
        expect(snapshot.attempt.input.review!.implementation!.files).toEqual(
          units.map((unit) => `src/${unit}.ts`),
        );

        const late = finding('A-late', {
          file: 'src/first.ts:1',
          scenario: 'The first unit breaks when consumed by the complete chain',
          evidence: completeRepair
            ? 'Independent review exposes a first-unit defect'
            : 'Review of the composed A→C result exposes the first-unit defect',
        });
        await h.call('report', {
          token: reviewer.workerToken,
          verdict: 'rejected',
          summary: 'Late blocking finding belongs to A',
          review: { findings: [late], resolved: [] },
        });
        h.open('review-0');
        const recovery = await heldStep(h, runId, 'plan', 1);
        snapshot = current(h, runId);
        expect(snapshot.attempt.input.review?.role).toBe('recovery');
        expect(snapshot.attempt.input.review?.findings.map((one) => one.id)).toContain(late.id);
        expect(codeCalls(h)).toHaveLength(units.length);
        const replacement = structuredClone(originalPlan);
        replacement.revision = 'p2';
        replacement.parentRevision = 'p1';
        replacement.units[0] = {
          ...replacement.units[0]!,
          unitRevision: 'first-2',
          goal: 'Repair the late first-unit finding in the composed chain',
          findingRefs: [late.id],
        };
        const strategy = {
          summary: 'Repair A in place and rerun the independent final gate',
          slices: [
            {
              title: 'Repair A',
              acceptance: 'The late composed-chain finding no longer reproduces',
            },
          ],
        };
        await expect(
          h.call('report', {
            token: recovery.workerToken,
            verdict: 'done',
            summary: 'Stale recovery parent must not replace accepted evidence',
            plan: { ...replacement, parentRevision: 'p0' },
            strategy,
          }),
        ).rejects.toThrow(/stale parent/);
        expect(snapshot.group.unitPlan!.revision.revision).toBe('p1');
        expect(snapshot.group.unitPlan!.units).toEqual(accepted);
        await h.call('report', {
          token: recovery.workerToken,
          verdict: 'done',
          summary: 'CAS replacement covers the late A finding',
          plan: replacement,
          strategy,
        });
        h.open('plan-1');
        await heldStep(h, runId, 'code', units.length);
        snapshot = current(h, runId);
        expect(snapshot.group.unitPlan!.revision.revision).toBe('p2');
        expect(snapshot.group.unitPlan!.history).toHaveLength(1);
        expect(snapshot.group.unitPlan!.history[0]!.units).toEqual(accepted);
        expect(snapshot.group.unitPlan!.units.every((unit) => unit.handoff === undefined)).toBe(
          true,
        );
        expect(snapshot.group.unitPlan!.units.map((unit) => unit.status)).toEqual(
          completeRepair ? ['active'] : ['active', 'planned'],
        );
        expect(snapshot.group.singleUnit).toMatchObject({
          unitId: 'first',
          planRevision: 'p2',
          unitRevision: 'first-2',
        });
        expect(new Set(codeCalls(h).map((call) => call.cwd)).size).toBe(1);
        expect(current(h, runId).state.run.id).toBe(runId);
        expect(current(h, runId).group.slug).toBe(groupId);
        assertSingleWriter(h, runId);
        if (!completeRepair) {
          expect(codeCalls(h)).toHaveLength(3);
          expect(snapshot.group.unitPlan!.revision.units.map((unit) => unit.id)).toEqual([
            'first',
            'third',
          ]);
          await expect(h.call('apply', { runId })).rejects.toThrow();
          return;
        }
        await acceptWriter(f, runId, 1);
        await until('revised final starts', () => f.starts === 4);
        expect(
          current(h, runId).state.verificationReceipts!.filter(
            (receipt) =>
              receipt.planRevision === 'p2' &&
              receipt.scope === 'target' &&
              receipt.status === 'passed',
          ),
        ).toHaveLength(1);
        await expect(h.call('apply', { runId })).rejects.toThrow();
        await f.finish(3, 0);
        const finalReviewer = await heldStep(h, runId, 'review', 1);
        await h.call('report', {
          token: finalReviewer.workerToken,
          verdict: 'done',
          summary: 'Independently verified the first-unit repair',
          review: {
            findings: [],
            resolved: [
              {
                id: late.id,
                evidence: 'Read A and reproduced the composed-chain regression; now fixed',
              },
            ],
          },
        });
        h.open('review-1');
        const qa = await heldStep(h, runId, 'qa', 0);
        await expect(h.call('apply', { runId })).rejects.toThrow();
        await h.call('report', {
          token: qa.workerToken,
          verdict: 'done',
          summary: 'QA accepts the complete chain after repaired final verification',
        });
        h.open('qa-0');
        await h.waitFor(runId, (view) => view.groups[0]?.status === 'merged');
        expect(existsSync(join(h.repo, 'src/first.ts'))).toBe(false);
        await h.call('apply', { runId });
        expect(deliveredFile(h, 'first')).toBe('export const first = 4;\n');
        expect(existsSync(join(h.repo, 'src/third.ts'))).toBe(false);
        expect(existsSync(join(h.repo, 'src/second.ts'))).toBe(false);
        expect(codeCalls(h)).toHaveLength(2);
        expect(new Set(codeCalls(h).map((call) => call.cwd)).size).toBe(1);
        expect(current(h, runId).state.run.id).toBe(runId);
        expect(current(h, runId).group.slug).toBe(groupId);
        assertSingleWriter(h, runId);
      } finally {
        await closeChain(h);
      }
    },
    60_000,
  );
});
