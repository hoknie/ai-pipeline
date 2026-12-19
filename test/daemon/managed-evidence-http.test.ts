import { expect, it, vi } from 'vitest';
import { startWebServer } from '../../src/presentation/web/index.ts';
import type { ConfigEditorResponse } from '../../src/presentation/ipc/contract/index.ts';
import { managedTemplate } from '../fixtures/managed-template.ts';
import { singleUnitScope } from '../../src/feature/runs/types/index.ts';
import type { WorkerCheckResult } from '../../src/feature/runs/types/verification/worker.ts';
import { settle, startRun, until } from './harness.ts';
import { codeCalls, expire, writerFor } from './implementation-continuation-helpers.ts';
import { controlledLaunch, writers } from './implementation-supervisor.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation } from './managed-checks-helpers.ts';
import {
  evidenceConfig,
  evidencePanel,
  operatorView,
  protectedCommands,
  readerCannotPause,
} from './managed-evidence-http.ts';

vi.mock('../../src/feature/agents/services/supervisor.ts', async (original) => {
  const native = await original<typeof import('../../src/feature/agents/services/supervisor.ts')>();
  return {
    ...native,
    launchProcess: (...args: Parameters<typeof native.launchProcess>) =>
      controlledLaunch(native.launchProcess, ...args),
  };
});

it('P10-F04: real HTTP distinguishes saved-output readers, stale CAS and a protected stop', async () => {
  let now = Date.now();
  const f = await executionFixture(evidenceConfig, null, {
    environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
    now: () => now,
    output: { stdout: 'café\n', stderr: '' },
  });
  const { h } = f;
  let panel: Awaited<ReturnType<typeof evidencePanel>> | undefined;
  try {
    const { state, group, attempt, token } = await heldImplementation(h, 1, true, 'observe', 0);
    const id = state.run.id;
    const path = `/api/runs/${id}/groups/${group.slug}/steps/code`;
    await until('session persisted', () => !!attempt.sessionId);
    const { receiptId } = (await h.call('worker_check_request', {
      token,
      singleUnit: singleUnitScope(state, group, attempt),
      checkId: 'gate',
    })) as WorkerCheckResult;
    await f.finish(0, 1);
    await until(
      'saved output ready',
      () => f.releases === 1 && state.verificationReceipts?.[0]?.status === 'failed',
    );
    panel = await evidencePanel(h, startWebServer);
    const admin = await panel.signIn('operator');
    const reader = await panel.signIn('reader');
    const before = await operatorView(admin, path);
    expect(before.actions).toContain('pause');
    await readerCannotPause(reader, path, before.revision);
    const uri = `${path}/artifacts/check-output?attempt=${attempt.seq}&receiptId=${receiptId}`;
    const stdout = `${uri}&stream=stdout&limit=4`;
    const first = await admin.request(`${stdout}&offset=0`);
    expect(first).toMatchObject({
      status: 200,
      data: {
        base64: Buffer.from('café\n').subarray(0, 4).toString('base64'),
        nextOffset: 4,
        eof: false,
      },
    });
    const nextOffset = (first.data as { nextOffset: number }).nextOffset;
    const second = await admin.request(`${stdout}&offset=${nextOffset}`);
    expect(second).toMatchObject({
      status: 200,
      data: {
        base64: Buffer.from('café\n').subarray(4).toString('base64'),
        nextOffset: 6,
        eof: true,
      },
    });
    expect(await reader.request(`${stdout}&offset=${nextOffset}`)).toEqual(second);
    expect(await reader.request(`${uri}&stream=stderr&offset=0&limit=4`)).toMatchObject({
      status: 200,
      data: { base64: '', nextOffset: 0, eof: true, complete: true },
    });
    expect(f.starts).toBe(1);
    expect((await operatorView(admin, path)).revision).toBe(before.revision);
    const prior = before.revision;
    now += 1000;
    await expire(h, id, attempt.seq);
    await until('writer stopped', () => writerFor(h, 0).stopped);
    await writerFor(h, 0).proveExit();
    await until(
      'protected stop',
      () => group.singleUnit?.continuation?.stopReason === 'max_continuations',
    );
    const wallet = structuredClone(group.singleUnit);
    const command = await protectedCommands(admin, path, prior);
    const freshSession = await panel.signIn('operator');
    expect(await freshSession.request(`${path}/operator`, command.pause)).toEqual(command.ack);
    await settle(h);
    expect((await operatorView(freshSession, path)).revision).toBe(command.ack.data.revision);
    expect(state.run.hold).toBe('paused');
    expect(group.singleUnit).toEqual(wallet);
    expect(f.starts).toBe(1);
    expect(codeCalls(h)).toHaveLength(1);
  } finally {
    try {
      await panel?.web.close();
    } finally {
      try {
        await Promise.all(writers.map((writer) => writer.proveExit()));
      } finally {
        await h.close();
      }
    }
  }
}, 30_000);

it('P10-F04: the editor HTTP write captures observe only in new snapshots and supports rollback', async () => {
  const f = await executionFixture(evidenceConfig);
  const { h } = f;
  let panel: Awaited<ReturnType<typeof evidencePanel>> | undefined;
  try {
    panel = await evidencePanel(h, startWebServer);
    const admin = await panel.signIn('operator');
    const reader = await panel.signIn('reader');
    await h.call('queue_settings', { repository: h.repo, parallel: 4 });
    h.script({ plan: [{ waitFor: h.gate('rollout-snapshot'), noReport: true }] });
    const states = h.running.application.services.runs.states;
    const enqueue = async (task: string) => {
      const { runId } = await startRun(h, { repository: h.repo, pipeline: 'feature', task });
      return states.get(runId).run;
    };
    const old = await enqueue('Original legacy snapshot');
    const pipeline = async () => {
      const response = await admin.request('/api/config');
      expect(response.status).toBe(200);
      const view = response.data as ConfigEditorResponse;
      expect(view.errors).toEqual([]);
      return view.pipelines.find((entry) => entry.id === 'feature')!;
    };
    const original = await pipeline();
    const route = '/api/config/pipelines/feature';
    const change = {
      revision: original.revision,
      level: 'project',
      value: {
        ...original.raw,
        steps: (original.raw.steps as Record<string, unknown>[]).map((step) =>
          step.id === 'code' ? { ...step, managed_implementation: managedTemplate } : step,
        ),
      },
    };
    const denied = await reader.request(route, change, 'PUT');
    expect(denied.status).toBe(403);
    expect(await pipeline()).toEqual(original);
    const enabled = await admin.request(route, change, 'PUT');
    expect(enabled).toMatchObject({ status: 200, data: { ok: true } });
    const observe = await enqueue('New snapshot in observe');
    expect(observe.implementationProgress?.mode).toBe('observe');
    expect(observe.unitPlan).toMatchObject({ stepId: 'code' });
    expect(old.implementationProgress ?? null).toBeNull();
    expect(old.unitPlan ?? null).toBeNull();
    const observed = await pipeline();
    expect(observed.revision).not.toBe(original.revision);
    const disabled = await admin.request(
      route,
      { ...change, revision: observed.revision, value: original.raw },
      'PUT',
    );
    expect(disabled).toMatchObject({ status: 200, data: { ok: true } });
    const rolledBack = await enqueue('New snapshot after rollback');
    expect(rolledBack.implementationProgress ?? null).toBeNull();
    expect(rolledBack.unitPlan ?? null).toBeNull();
    expect(observe.implementationProgress?.mode).toBe('observe');
    expect(observe.unitPlan).toMatchObject({ stepId: 'code' });
    expect(old.implementationProgress ?? null).toBeNull();
    expect(old.unitPlan ?? null).toBeNull();
    await settle(h);
    expect(codeCalls(h)).toHaveLength(0);
    expect(f.starts).toBe(0);
  } finally {
    try {
      await panel?.web.close();
    } finally {
      await h.close();
    }
  }
}, 30_000);
