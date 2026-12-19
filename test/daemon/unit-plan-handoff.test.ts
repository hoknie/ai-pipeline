import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { controlledLaunch, writers } from './implementation-supervisor.ts';
import { agentCalls, codeCalls, writerFor } from './implementation-continuation-helpers.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { worker, value, type Worker } from './managed-checks-helpers.ts';
import { planConfig, input, revision } from '../feature/runs/unit-plan.helpers.ts';
import { singleUnitScope } from '../../src/feature/runs/types/index.ts';
import { startRun, until, settle, git } from './harness.ts';
import { groupRef } from '../../src/feature/runs/types/index.ts';
import type { WorkerCheckResult } from '../../src/feature/runs/types/verification/worker.ts';

vi.mock('../../src/feature/agents/services/supervisor.ts', async (original) => {
  const native = await original<typeof import('../../src/feature/agents/services/supervisor.ts')>();
  return {
    ...native,
    launchProcess: (...args: Parameters<typeof native.launchProcess>) =>
      controlledLaunch(native.launchProcess, ...args),
  };
});

const config = planConfig
  .replace('coder: { name: Coder,', 'coder: { permissions: full, name: Coder,')
  .replace(
    'required_checks: [npm run check]',
    'required_checks: [npm run check], verification: { v: 1, revision: catalog-1, checks: [{ id: target, command: npm test, scope: target, source: fixture, revision: v1, argv: [npm, test], cwd: . }, { id: gate, command: npm run check, scope: final, source: fixture, revision: v1, argv: [npm, run, check], cwd: . }] }',
  );

describe('unit plan saved CLI exit through daemon verification preflight', () => {
  it.each([
    'fresh',
    'boundary-identities',
    'edited-after-cli-exit',
    'lost-ack',
    'cancel-before-publication',
    'cancel-after-publication',
  ] as const)(
    'binds a separate exact tree proof to fresh target facts: %s',
    async (mode) => {
      const fixture = await executionFixture(config, null, {
        environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
        now: () => 1_000_000,
      });
      const { h } = fixture;
      let client: Worker | undefined;
      try {
        h.script({
          plan: [{ waitFor: h.gate('plan'), noReport: true }],
          code: [0, 1].map((index) => ({
            waitFor: h.gate(`unit-${index}`),
            noReport: true,
            usage: [{ input: 10, output: 2 }],
          })),
          review: [{ waitFor: h.gate('review'), noReport: true }],
        });
        const created = await startRun(h, {
          repository: h.repo,
          pipeline: 'feature',
          groups: [{ title: 'Group', task: 'First and second verified units' }],
          unitPlan: { v: 1, stepId: 'code' },
          implementationContinuation: input().implementationContinuation,
        });
        const runs = h.running.application.services.runs;
        const state = runs.states.get(created.runId);
        const group = state.groups[0]!;
        await until('planner token', () => agentCalls(h).some((c) => c.step === 'plan'));
        const plan = revision(state);
        if (mode === 'boundary-identities') {
          plan.revision = 'p'.repeat(200);
          plan.units[0]!.id = 'u'.repeat(200);
          plan.units[0]!.unitRevision = 'r'.repeat(200);
          plan.units[1]!.dependsOn = [plan.units[0]!.id];
        }
        await h.call('report', {
          token: agentCalls(h).find((c) => c.step === 'plan')!.workerToken,
          verdict: 'done',
          summary: 'Explicit executable plan',
          plan,
        });
        h.open('plan');
        await until(
          'first writer session',
          () => codeCalls(h).length === 1 && !!group.attempts.at(-1)?.sessionId,
        );
        const attempt = group.attempts.at(-1)!;
        const scope = singleUnitScope(state, group, attempt)!;
        expect(scope.inputRev.length).toBeLessThanOrEqual(200);
        const token = codeCalls(h)[0]!.workerToken;
        const tree = codeCalls(h)[0]!.cwd;
        writeFileSync(join(tree, 'lib.ts'), 'export const value = 2;\n');
        client = await worker(h, token);
        const check = value<WorkerCheckResult>(
          await client.call('request', { checkId: 'target', singleUnit: scope }),
        );
        await fixture.finish(0, 0);
        await until(
          'target receipt passed',
          () =>
            state.verificationReceipts?.find((r) => r.id === check.receiptId)?.status === 'passed',
        );
        await until(
          'target executor released input protection',
          () => !runs.checks.hasActive(state.run.id, group.slug),
        );
        await h.call('report', {
          token,
          singleUnit: scope,
          verdict: 'done',
          summary: 'First unit target passed',
          implementation: {
            files: ['lib.ts'],
            resolutions: [],
            checks: [{ receiptId: check.receiptId }],
          },
        });
        h.open('unit-0');
        await until(
          'saved CLI exit awaiting physical proof',
          () => !!group.singleUnit?.admissions[0]?.pendingExit,
        );
        expect(group.unitPlan!.cursor).toBe(0);
        expect(attempt.report!.handoff).toBeUndefined();
        expect(codeCalls(h)).toHaveLength(1);
        const refName = groupRef(state.run, group.slug);
        const beforeRef = await git(tree, 'rev-parse', refName);
        const cancel = { kind: 'cancel', group: group.slug } as const;
        let publishedRef: string | undefined;
        const nativeApply = runs.engine.apply.bind(runs.engine);
        const apply = vi.spyOn(runs.engine, 'apply').mockImplementation(async (target, event) => {
          if (event.kind === 'commit_succeeded' && event.seq === attempt.seq) {
            if (mode === 'lost-ack')
              throw new Error('simulated durable ack loss after ref publication');
            if (mode === 'cancel-after-publication') {
              // Schedule the real cancel transition in the engine's serial section,
              // before the delayed ack; do not invent a submitted ref or ack.
              publishedRef = git(tree, 'rev-parse', refName);
              await nativeApply(target, cancel);
            }
          }
          return nativeApply(target, event);
        });
        const proof = {
          kind: 'unit_writer_exited' as const,
          scope,
          elapsedMs: 0,
          outside: { outsideChanges: [], outsideChangesUnknown: false },
        };
        for (const field of [
          'runId',
          'groupId',
          'unitId',
          'planRevision',
          'admissionId',
          'generation',
        ] as const) {
          const foreign = {
            ...proof,
            scope: { ...scope, [field]: field === 'generation' ? 999 : 'foreign' },
          };
          expect(await runs.verification.prepare(state, foreign)).toBeUndefined();
          await expect(
            runs.engine.serial(() => runs.engine.apply(state, foreign)),
          ).rejects.toThrow();
          expect(group.unitPlan!.cursor).toBe(0);
        }
        if (mode === 'edited-after-cli-exit')
          writeFileSync(join(tree, 'lib.ts'), 'changed after target\n');
        if (mode === 'cancel-before-publication')
          await h.call('cancel', { runId: state.run.id, group: group.slug });
        await writerFor(h, 0).proveExit();
        await until(
          'physical proof handoff settled',
          () =>
            attempt.report?.handoff === 'accepted' ||
            attempt.status === 'failed' ||
            (group.status === 'cancelled' &&
              group.singleUnit!.admissions.every((one) => one.runtimeExited)),
        );
        const acks = () =>
          apply.mock.calls.filter(
            ([, event]) => event.kind === 'commit_succeeded' && event.seq === attempt.seq,
          ).length;
        if (mode === 'fresh' || mode === 'boundary-identities') {
          await until('next unit after ack', () => codeCalls(h).length === 2);
          expect(group.unitPlan!.cursor).toBe(1);
          expect(group.unitPlan!.units[0]!.status).toBe('accepted');
          expect(group.singleUnit!.unitId).toBe('second');
          expect(acks()).toBe(1);
          await runs.engine.serial(() => runs.engine.apply(state, proof));
          await settle(h);
          expect(acks()).toBe(1);
          expect(group.unitPlan!.cursor).toBe(1);
          expect(codeCalls(h)).toHaveLength(2);
        } else if (mode === 'cancel-before-publication' || mode === 'cancel-after-publication') {
          await settle(h);
          expect(group).toMatchObject({ status: 'cancelled', mergeCommit: null });
          expect(group.unitPlan!.cursor).toBe(0);
          expect(attempt.report?.handoff).not.toBe('accepted');
          expect(codeCalls(h)).toHaveLength(1);
          expect(fixture.starts).toBe(1);
          await expect(h.call('apply', { runId: state.run.id })).rejects.toThrow();
          const retainedRef = await git(tree, 'rev-parse', refName);
          if (mode === 'cancel-before-publication') {
            expect(acks()).toBe(0);
            expect(retainedRef).toBe(beforeRef);
          } else {
            expect(acks()).toBe(1);
            expect(publishedRef).toBeDefined();
            expect(publishedRef).not.toBe(beforeRef);
            expect(retainedRef).toBe(publishedRef);
          }
          const savedPlan = structuredClone(group.unitPlan);
          apply.mockRestore();
          await h.restart();
          const reopened = h.running.application.services.runs;
          const saved = reopened.states.get(state.run.id);
          const cancelled = saved.groups.find((item) => item.slug === group.slug)!;
          const ack = { kind: 'commit_succeeded', group: group.slug, seq: attempt.seq } as const;
          for (const event of [proof, ack, ack]) {
            await reopened.engine.serial(() => reopened.engine.apply(saved, event));
            expect(cancelled).toMatchObject({ status: 'cancelled', mergeCommit: null });
            expect(cancelled.unitPlan).toEqual(savedPlan);
          }
          await settle(h);
          expect(
            cancelled.attempts.find((item) => item.seq === attempt.seq)?.report?.handoff,
          ).not.toBe('accepted');
          expect(await git(tree, 'rev-parse', refName)).toBe(retainedRef);
          expect(codeCalls(h)).toHaveLength(1);
          expect(fixture.starts).toBe(1);
          await expect(h.call('apply', { runId: state.run.id })).rejects.toThrow();
        } else if (mode === 'edited-after-cli-exit') {
          expect(group.unitPlan!.cursor).toBe(0);
          expect(acks()).toBe(0);
          expect(codeCalls(h)).toHaveLength(1);
        } else {
          expect(attempt.reason).toMatchObject({
            kind: 'git',
            message: expect.stringContaining('durable ack loss'),
          });
          expect(await git(tree, 'rev-parse', groupRef(state.run, group.slug))).not.toBe(beforeRef);
          expect(group.unitPlan!.cursor).toBe(0);
          expect(attempt.report?.handoff).not.toBe('accepted');
          apply.mockRestore();
          await h.restart();
          const reopened = h.running.application.services.runs;
          const saved = reopened.states.get(state.run.id);
          await reopened.engine.serial(() =>
            reopened.engine.apply(saved, {
              kind: 'commit_succeeded',
              group: group.slug,
              seq: attempt.seq,
            }),
          );
          expect(saved.groups[0]!.unitPlan!.cursor).toBe(0);
          expect(saved.groups[0]!.status).toBe('failed');
          expect(codeCalls(h)).toHaveLength(1);
        }
        apply.mockRestore();
      } finally {
        await client?.close();
        for (const writer of writers.filter((w) => codeCalls(h).some((c) => c.cwd === w.cwd)))
          await writer.proveExit();
        await h.close();
      }
    },
    30_000,
  );
});
