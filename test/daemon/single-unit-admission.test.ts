import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { singleUnitScope } from '../../src/feature/runs/types/unit/index.ts';
import type { SingleUnitDescriptor, UnitScope } from '../../src/feature/runs/types/unit/index.ts';
import { CONFIG } from '../feature/runs/review/helpers.ts';
import { harness, settle, startRun, until, type Harness } from './harness.ts';

const descriptor: SingleUnitDescriptor = {
  v: 1,
  stepId: 'code',
  unitId: 'parser',
  planRevision: 'p7',
  unitRevision: 'u3',
  inputRev: 'i9',
  budgetMs: 10_000,
};
const implementation = {
  files: ['lib.ts'],
  resolutions: [],
  checks: [{ command: 'npm run check', result: 'passed' as const, evidence: 'fixture passed' }],
};

function calls(h: Harness): { step: string; workerToken: string }[] {
  const path = join(h.fakeState, 'calls.jsonl');
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : [];
}

async function heldCode(h: Harness, singleUnit?: SingleUnitDescriptor) {
  h.script({
    plan: [{}],
    code: [{ waitFor: h.gate('code-exit'), noReport: true }],
    review: [{ waitFor: h.gate('review-exit'), noReport: true }],
  });
  const created = await startRun(h, {
    repository: h.repo,
    pipeline: 'feature',
    task: 'Single-unit admission fixture',
    ...(singleUnit ? { singleUnit } : {}),
  });
  await until('gated code worker', () => calls(h).some((call) => call.step === 'code'));
  const state = h.running.application.services.runs.states.get(created.runId);
  const group = state.groups[0]!;
  const attempt = group.attempts.at(-1)!;
  expect(attempt.stepId).toBe('code');
  expect(attempt.status).toBe('running');
  return {
    state,
    group,
    attempt,
    token: calls(h).find((call) => call.step === 'code')!.workerToken,
  };
}

function report(token: string, singleUnit?: UnitScope) {
  return {
    token,
    verdict: 'done' as const,
    summary: 'Fixture implementation',
    feedback: null,
    questions: null,
    implementation,
    ...(singleUnit ? { singleUnit } : {}),
  };
}

describe('single-unit admission through a real daemon and gated fake workers', () => {
  it('accepts a worker report with the maximum-length implementation step ID', async () => {
    const stepId = 'x'.repeat(200);
    const h = await harness(
      CONFIG.replace('id: code,', `id: ${stepId},`).replace('goto: code,', `goto: ${stepId},`),
    );
    try {
      h.script({ plan: [{}], [stepId]: [{ waitFor: h.gate('long-step-exit'), noReport: true }] });
      const created = await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        task: 'long step',
        singleUnit: { ...descriptor, stepId },
      });
      await until('long-step writer', () => calls(h).some((call) => call.step === stepId));
      const state = h.running.application.services.runs.states.get(created.runId);
      const group = state.groups[0]!;
      const attempt = group.attempts.at(-1)!;
      const scope = singleUnitScope(state, group, attempt)!;
      const token = calls(h).find((call) => call.step === stepId)!.workerToken;
      await h.call('report', report(token, scope));
      expect(attempt.report?.implementation).toEqual(implementation);
    } finally {
      await h.close();
    }
  }, 30_000);
  it.each([
    ['empty revision', { ...descriptor, planRevision: '' }],
    ['unknown version', { ...descriptor, v: 2 }],
    ['unsuitable step', { ...descriptor, stepId: 'plan' }],
  ] as const)(
    'rejects %s before starting any fake worker',
    async (_label, invalid) => {
      const h = await harness(CONFIG);
      try {
        await expect(
          startRun(h, {
            repository: h.repo,
            pipeline: 'feature',
            task: 'Invalid single-unit admission fixture',
            // Deliberately send an invalid wire value through the real IPC boundary.
            singleUnit: invalid as SingleUnitDescriptor,
          }),
        ).rejects.toThrow();
        await settle(h);
        expect(calls(h)).toEqual([]);
      } finally {
        await h.close();
      }
    },
    30_000,
  );

  it('persists the accepted scope and one elapsed watermark across database restart', async () => {
    let now = 1_000_000;
    const h = await harness(CONFIG, {}, { now: () => now });
    try {
      const { state, group, attempt, token } = await heldCode(h, descriptor);
      const scope = singleUnitScope(state, group, attempt)!;
      expect(scope).toEqual({
        runId: state.run.id,
        groupId: group.slug,
        stepId: 'code',
        unitId: 'parser',
        planRevision: 'p7',
        unitRevision: 'u3',
        inputRev: 'i9',
        admissionId: expect.any(String),
        attemptSeq: attempt.seq,
        generation: attempt.generation,
      });
      expect(attempt.input.singleUnit).toEqual(scope);
      expect(state.run.singleUnit).toEqual(descriptor);
      expect(state.verificationReceipts ?? []).toEqual([]);
      const before = (await h.group(state.run.id, group.slug)).singleUnit!;
      expect(before).toMatchObject({
        ...descriptor,
        owner: {
          admissionId: scope.admissionId,
          attemptSeq: scope.attemptSeq,
          generation: scope.generation,
          revoked: false,
          exited: false,
          spawned: true,
        },
        limitMs: 10_000,
        spentMs: 0,
        remainingMs: 10_000,
      });
      expect(JSON.stringify(before)).not.toContain(token);
      expect(group.singleUnit!.admissions).toHaveLength(1);

      // Re-deliver the actual physical start effect while its writer is still alive.
      const runs = h.running.application.services.runs;
      await runs.effects.perform(state, [
        { kind: 'start_attempt', run: state.run.id, group: group.slug, seq: attempt.seq },
      ]);
      await settle(h);
      expect(calls(h).filter((call) => call.step === 'code')).toHaveLength(1);
      expect(group.singleUnit!.admissions).toHaveLength(1);
      expect(runs.effects.attemptFor(token)).toEqual({
        run: state.run.id,
        group: group.slug,
        seq: attempt.seq,
      });

      // Every mismatch is rejected independently, while the real owner is still alive.
      await expect(
        h.call('report', report('old-worker-token-not-issued', scope)),
      ).rejects.toThrow();
      expect(attempt.report).toBeNull();
      await expect(h.call('report', report(token))).rejects.toThrow();
      for (const key of [
        'groupId',
        'planRevision',
        'unitRevision',
        'inputRev',
        'admissionId',
      ] as const) {
        await expect(
          h.call('report', report(token, { ...scope, [key]: `${scope[key]}-stale` })),
        ).rejects.toThrow();
        expect(attempt.report).toBeNull();
        expect(group.singleUnit!.spentMs).toBe(0);
        expect(calls(h).filter((call) => call.step === 'code')).toHaveLength(1);
      }
      for (const key of [
        'runId',
        'groupId',
        'stepId',
        'unitId',
        'planRevision',
        'unitRevision',
        'inputRev',
        'admissionId',
      ] as const) {
        for (const value of [` ${scope[key]}`, `${scope[key]} `]) {
          await expect(h.call('report', report(token, { ...scope, [key]: value }))).rejects.toThrow(
            /scope/,
          );
          expect(attempt.report).toBeNull();
        }
      }
      await h.call('report', report(token, scope));
      expect(attempt.report?.implementation).toEqual(implementation);

      // No synthetic first observation: the normal writer watcher reads now().
      now += 2500;
      h.open('code-exit');
      await until(
        'trusted process-exit elapsed observation',
        () => group.singleUnit!.spentMs === 2500 && !!group.singleUnit!.admissions[0]!.pendingExit,
      );
      // This runtime has no containment guarantee. Even absent PGID is not proof
      // against escaped descendants: hold handoff and the replacement writer.
      expect(group.singleUnit!.admissions[0]!.exited).toBe(false);
      expect(calls(h).some((call) => call.step === 'review')).toBe(false);
      // No descendants are working in this fake. Unknown containment still fences
      // the writer, but advancing idle wall time must not consume its wallet.
      now += 5000;
      await settle(h);
      expect(group.singleUnit!.spentMs).toBe(2500);
      expect(group.singleUnit!.admissions[0]!.exited).toBe(false);
      const replay = async () => {
        const runs = h.running.application.services.runs;
        const current = runs.states.get(state.run.id);
        await runs.engine.serial(() =>
          runs.engine.apply(current, { kind: 'unit_elapsed', scope, elapsedMs: 2500 }),
        );
      };
      await replay();
      const saved = (await h.group(state.run.id, group.slug)).singleUnit!;
      expect(saved).toMatchObject({
        unitId: 'parser',
        planRevision: 'p7',
        unitRevision: 'u3',
        inputRev: 'i9',
        owner: { admissionId: scope.admissionId, revoked: true, exited: false },
        limitMs: 10_000,
        spentMs: 2500,
        remainingMs: 7500,
      });
      await expect(h.call('report', report(token, scope))).rejects.toThrow();
      const oldApplication = h.running.application;
      await h.restart();
      expect(h.running.application).not.toBe(oldApplication);
      await replay();
      expect((await h.group(state.run.id, group.slug)).singleUnit).toEqual(saved);
      const reopened = h.running.application.services.runs.states.get(state.run.id);
      expect(reopened.run.singleUnit).toEqual(descriptor);
      expect(reopened.groups[0]!.singleUnit!.admissions).toHaveLength(1);
      expect(reopened.groups[0]!.singleUnit!.admissions[0]!.elapsedMs).toBe(2500);
      expect(calls(h).filter((call) => call.step === 'code')).toHaveLength(1);
      await expect(h.call('report', report(token, scope))).rejects.toThrow();
    } finally {
      await h.close();
    }
  }, 30_000);

  it('keeps a legacy run unopted and accepts its existing worker report format', async () => {
    const h = await harness(CONFIG);
    try {
      const { state, group, attempt, token } = await heldCode(h);
      expect(state.run.singleUnit).toBeNull();
      expect(group.singleUnit).toBeUndefined();
      expect(attempt.input.singleUnit).toBeUndefined();
      expect((await h.group(state.run.id, group.slug)).singleUnit).toBeUndefined();
      await h.call('report', report(token));
      expect(attempt.report?.implementation).toEqual(implementation);
      await h.restart();
      const reopened = h.running.application.services.runs.states.get(state.run.id);
      expect(reopened.run.singleUnit).toBeNull();
      expect(reopened.groups[0]!.singleUnit).toBeUndefined();
      expect((await h.group(state.run.id, group.slug)).singleUnit).toBeUndefined();
      expect(
        reopened.groups[0]!.attempts.find((one) => one.seq === attempt.seq)?.report?.implementation,
      ).toEqual(implementation);
    } finally {
      await h.close();
    }
  }, 30_000);
});
