import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { operatorControls } from '../../src/feature/runs/services/index.ts';
import {
  singleUnitScope,
  type ObservationsView,
  type RunState,
} from '../../src/feature/runs/types/index.ts';
import { CHECK_ADMISSION_LIMIT } from '../../src/feature/runs/types/verification/admission.ts';
import { request } from '../../src/presentation/ipc/client/index.ts';
import type { ParamsOf } from '../../src/presentation/ipc/contract/index.ts';
import { harness, startRun, until, type Harness } from './harness.ts';
import { agentCalls } from './implementation-continuation-helpers.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation, managedConfig, value, worker } from './managed-checks-helpers.ts';

function target(state: RunState) {
  return { runId: state.run.id, group: state.groups[0]!.slug, step: 'code' };
}

function atRevision(state: RunState, expectedRevision = state.revision!) {
  return { ...target(state), expectedRevision };
}

function isStale(error: unknown) {
  return (error as { remoteCode?: string }).remoteCode === 'operator.stale';
}

// Runtime observations can advance the run revision even while the fake writer is gated.
// Only retry a definite CAS rejection, not a transport failure or other errors.
async function atLatest<T>(what: string, operation: (suffix: number) => Promise<T>): Promise<T> {
  let result!: T;
  let suffix = 0;
  await until(what, async () => {
    try {
      result = await operation(++suffix);
      return true;
    } catch (error) {
      if (!isStale(error)) throw error;
      return false;
    }
  });
  return result;
}

async function control(
  h: Harness,
  state: RunState,
  action: 'pause' | 'continue' | 'cancel',
  key: string,
) {
  return atLatest(`operator ${action}`, async (suffix) => {
    const params = { ...atRevision(state), action, key: `${key}-${suffix}` };
    return { params, acknowledgment: await h.call('run_operator', params) };
  });
}

it('P9-40: cancels the waiting standalone code group by its projected step before first admission', async () => {
  // This standalone policy requires managed review, but does not require strategy recovery.
  const h = await harness(
    managedConfig
      .replace('        - { id: plan, specialist: plan }\n', '')
      .replace(' recovery_step: plan, escalation_specialist: strong,', '')
      .replace('name: Coder', 'name: Coder, max: 1'),
  );
  try {
    h.script({ code: [{ waitFor: h.gate('busy-writer'), noReport: true }] });
    const { runId } = await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [
        { title: 'busy', task: 'Occupy coder' },
        { title: 'waiting', task: 'Await coder' },
      ],
      singleUnit: {
        v: 1,
        stepId: 'code',
        unitId: 'one',
        planRevision: 'p1',
        unitRevision: 'u1',
        inputRev: 'i1',
        budgetMs: 100000,
      },
    });
    const view = await h.waitFor(
      runId,
      (run) =>
        run.groups.some((row) => row.slug === 'waiting' && row.wait?.reason === 'specialist'),
      3000,
    );
    const row = view.groups.find((row) => row.slug === 'waiting')!;
    expect(row).toMatchObject({ slug: 'waiting', step: null, status: 'waiting', wait: { max: 1 } });
    const state = h.running.application.services.runs.states.get(runId);
    const group = state.groups[1]!;
    expect(group.status).toBe('queued');
    expect(group.singleUnit).toBeUndefined();
    expect(group.attempts).toEqual([]);
    const detail = await h.group(runId, row.slug);
    expect(detail).toMatchObject({
      cancelRoute: 'operator',
      managedCancelStep: 'code',
      attempts: [],
    });
    expect(detail.singleUnit).toBeUndefined();
    expect(detail.unitPlan).toBeUndefined();
    const scope = { runId, group: row.slug, step: detail.managedCancelStep! };
    const read = async () =>
      ((await h.call('run_observations', scope)) as ObservationsView).managed!;
    const projection = await read();
    expect(projection).toMatchObject({
      step: 'code',
      status: 'queued',
      revision: expect.any(Number),
    });
    expect(projection.actions).toContain('cancel');
    await expect(h.call('cancel', { runId, group: row.slug, legacyGroup: true })).rejects.toThrow(
      'Current step requires managed cancellation',
    );
    await expect(
      h.call('run_operator', {
        ...scope,
        action: 'cancel',
        key: 'stale-before-admission',
        expectedRevision: projection.revision - 1,
      }),
    ).rejects.toMatchObject({ remoteCode: 'operator.stale' });
    expect(group.status).toBe('queued');

    const { command, acknowledgment } = await atLatest(
      'cancel before first admission',
      async (suffix) => {
        const command = {
          ...scope,
          action: 'cancel' as const,
          key: `cancel-waiting-${suffix}`,
          expectedRevision: (await read()).revision,
        };
        return { command, acknowledgment: await h.call('run_operator', command) };
      },
    );
    expect(acknowledgment).toEqual({
      ...scope,
      action: 'cancel',
      revision: command.expectedRevision + 1,
    });
    await expect(h.call('run_operator', command)).resolves.toEqual(acknowledgment);
    await expect(h.call('run_operator', { ...command, action: 'pause' })).rejects.toMatchObject({
      remoteCode: 'operator.key_conflict',
    });
    expect((await h.group(runId, row.slug)).status).toBe('cancelled');
    const busy = state.groups[0]!;
    expect(busy.status).toBe('running');
    await until('first code process reached its gate', () =>
      agentCalls(h).some((call) => call.step === 'code'),
    );
    h.open('busy-writer');
    const admission = busy.singleUnit!.admissions[0]!;
    const scopeOfBusy = singleUnitScope(state, busy, busy.attempts[0]!)!;
    await until(
      'busy writer CLI exit or physical proof',
      () => !!admission.pendingExit || admission.exited,
      3000,
    );
    if (!admission.exited) {
      // Some hosts report only the fake CLI exit. Exercise the scheduler after the delayed proof.
      const { engine } = h.running.application.services.runs;
      await engine.serial(() =>
        engine.apply(state, {
          kind: 'unit_writer_exited',
          scope: scopeOfBusy,
          elapsedMs: admission.elapsedMs,
          outside: { outsideChanges: [], outsideChangesUnknown: false },
        }),
      );
    }
    expect(admission.exited).toBe(true);
    await h.waitFor(runId, (run) => run.groups[0]?.status !== 'running', 3000);
    expect(group.attempts).toEqual([]);
    expect(group.singleUnit).toBeUndefined();
    expect(agentCalls(h).filter((call) => call.step === 'code')).toHaveLength(1);
  } finally {
    await h.close();
  }
});

it('serializes competing clients and returns the committed acknowledgment after reopening', async () => {
  const { h } = await executionFixture();
  try {
    const { state, group } = await heldImplementation(h, 1, true);
    const { commands, results } = await atLatest('competing pause clients', async (suffix) => {
      const commands = ['pause', 'competing-client'].map((key) => ({
        ...atRevision(state),
        action: 'pause' as const,
        key: `${key}-${suffix}`,
      }));
      const results = await Promise.allSettled(
        commands.map((params) => h.call('run_operator', params)),
      );
      const [a, b] = results;
      if (
        a?.status === 'rejected' &&
        b?.status === 'rejected' &&
        isStale(a.reason) &&
        isStale(b.reason)
      )
        throw a.reason;
      return { commands, results };
    });
    const index = results.findIndex((result) => result.status === 'fulfilled');
    const succeeded = results[index];
    const failed = results[1 - index];
    expect(succeeded?.status).toBe('fulfilled');
    expect(failed?.status).toBe('rejected');
    if (succeeded?.status !== 'fulfilled' || failed?.status !== 'rejected')
      throw new Error('expected one winner');
    const pause = commands[index]!;
    const { value: accepted } = succeeded;
    expect(accepted).toEqual({
      ...target(state),
      action: 'pause',
      revision: pause.expectedRevision + 1,
    });
    expect(failed.reason).toMatchObject({ remoteCode: 'operator.stale' });
    expect(state.run.hold).toBe('paused');
    expect(group.status).not.toBe('cancelled');
    await expect(h.call('run_operator', { ...pause, action: 'cancel' })).rejects.toMatchObject({
      remoteCode: 'operator.key_conflict',
    });
    await h.restart();
    const restored = h.running.application.services.runs.states.get(state.run.id);
    const revision = restored.revision;
    expect(restored.operatorPaused).toBe(true);
    await expect(h.call('run_operator', pause)).resolves.toEqual(accepted);
    expect(restored.revision).toBe(revision);
  } finally {
    await h.close();
  }
});

it('admits one managed rerun and denies a foreign receipt, stale scope, strict pin and spent budget', async () => {
  const fixture = await executionFixture();
  const { h } = fixture;
  let agent: Awaited<ReturnType<typeof worker>> | undefined;
  try {
    const { state, group, attempt, token } = await heldImplementation(h, 1, true);
    agent = await worker(h, token);
    const { receiptId } = value<{ receiptId: string }>(
      await agent.call('request', {
        checkId: 'gate',
        singleUnit: singleUnitScope(state, group, attempt),
      }),
    );
    await fixture.finish(0, 1);
    await until(
      'terminal check',
      () => state.verificationReceipts?.[0]?.completion != null && fixture.releases === 1,
    );
    const canRerun = (candidate: RunState) =>
      operatorControls(candidate, group.slug, 'code', Date.now()).actions.includes('rerun');
    expect(canRerun(state)).toBe(true);
    const stale = structuredClone(state);
    stale.verificationReceipts![0]!.inputRev = 'obsolete';
    expect(canRerun(stale)).toBe(false);
    const pin = structuredClone(state);
    pin.run.provider = 'another-provider';
    expect(canRerun(pin)).toBe(false);
    const spent = structuredClone(state);
    const prior = spent.verificationReceipts![0]!;
    spent.verificationReceipts = Array.from({ length: CHECK_ADMISSION_LIMIT }, (_, i) => ({
      ...prior,
      id: `spent-${i}`,
      generation: i === 0 ? prior.generation : 99,
    }));
    expect(canRerun(spent)).toBe(false);
    const rerun = {
      action: 'rerun',
      previousReceipt: receiptId,
      reason: 'Confirm the failure',
    } as const;
    await expect(
      h.call('run_operator', {
        ...atRevision(state, state.revision! - 1),
        ...rerun,
        key: 'obsolete-retry',
      }),
    ).rejects.toMatchObject({ remoteCode: 'operator.stale' });
    await atLatest('foreign receipt rejection', async (suffix) => {
      try {
        await h.call('run_operator', {
          ...atRevision(state),
          ...rerun,
          previousReceipt: 'other-scope',
          key: `foreign-${suffix}`,
        });
      } catch (error) {
        if (isStale(error)) throw error;
        expect(error).toMatchObject({ message: expect.stringMatching(/current terminal receipt/) });
        return;
      }
      throw new Error('admitted a foreign receipt');
    });
    expect(state.verificationReceipts).toHaveLength(1);
    const { retry, first, second } = await atLatest('concurrent rerun replay', async (suffix) => {
      const retry = { ...atRevision(state), ...rerun, key: `retry-${suffix}` };
      const [a, b] = await Promise.allSettled([
        h.call('run_operator', retry),
        h.call('run_operator', retry),
      ]);
      if (
        a.status === 'rejected' &&
        b.status === 'rejected' &&
        isStale(a.reason) &&
        isStale(b.reason)
      )
        throw a.reason;
      if (a.status !== 'fulfilled' || b.status !== 'fulfilled')
        throw new Error('expected concurrent rerun and replay to succeed', { cause: [a, b] });
      return { retry, first: a.value, second: b.value };
    });
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      revision: retry.expectedRevision + 1,
      receiptId: expect.any(String),
    });
    await fixture.finish(1, 0);
    await until('rerun exits', () => fixture.releases === 2);
    expect(fixture.starts).toBe(2);
    expect(state.verificationReceipts).toHaveLength(2);
  } finally {
    await agent?.close();
    await h.close();
  }
});

async function admin(h: Harness, email: string) {
  const { url } = (await h.call('login_link_create', { email, admin: true })) as { url: string };
  return (await h.call('auth_link_login', { code: url.split('/auth/link/')[1]! })) as {
    user: { id: string };
  };
}

it('continues an operator hold after the writer exits and cancels the selected group', async () => {
  const { h } = await executionFixture();
  try {
    const { state, group } = await heldImplementation(h, 2, true);
    const other = state.groups[1]!;
    const actions = () => operatorControls(state, group.slug, 'code', Date.now()).actions;
    await control(h, state, 'pause', 'pause-all');
    const { engine } = h.running.application.services.runs;
    // The fake can report CLI exit without a process-tree proof on this host.
    // Deliver the delayed observation through the same machine event as production.
    for (const one of state.groups) {
      const admission = one.singleUnit!.admissions.at(-1)!;
      await until('CLI outcome or writer exit', () => !!admission.pendingExit || admission.exited);
      if (!admission.exited) {
        expect(actions()).not.toContain('continue');
        const scope = singleUnitScope(state, one, one.attempts.at(-1)!)!;
        await engine.serial(() =>
          engine.apply(state, {
            kind: 'unit_writer_exited',
            scope,
            elapsedMs: admission.elapsedMs,
            outside: { outsideChanges: [], outsideChangesUnknown: false },
          }),
        );
      }
    }
    await until('physical pause barrier', () => actions().includes('continue'));
    await expect(
      h.call('run_operator', {
        ...atRevision(state, state.revision! - 1),
        action: 'continue',
        key: 'obsolete-continue',
      }),
    ).rejects.toMatchObject({ remoteCode: 'operator.stale' });
    expect(state.run.hold).toBe('paused');
    const resume = await control(h, state, 'continue', 'continue');
    expect(resume.acknowledgment).toMatchObject({
      revision: resume.params.expectedRevision + 1,
    });
    expect(state.run.hold).toBeNull();
    await control(h, state, 'cancel', 'cancel-only-one');
    expect(group.status).toBe('cancelled');
    expect(other.status).not.toBe('cancelled');
  } finally {
    await h.close();
  }
});

it('rechecks current mutation permissions on replay and does not resume a human-only group', async () => {
  const { h } = await executionFixture();
  try {
    const { state, group } = await heldImplementation(h, 1, true);
    const settings = join(String(h.environment.XDG_CONFIG_HOME), 'aip');
    mkdirSync(settings, { recursive: true });
    writeFileSync(
      join(settings, 'settings.yaml'),
      'server: { enabled: true, public_url: "https://aip.example.com", default_role: viewer }\n',
    );
    const email = 'operator@example.test';
    const { user } = await admin(h, email);
    const backup = await admin(h, 'backup-admin@example.test');
    const command = (params: ParamsOf<'run_operator'>) =>
      request(h.socket, 'run_operator', params, 30_000, user.id);
    const pause = await atLatest('privileged pause', async (suffix) => {
      const params = {
        ...atRevision(state),
        action: 'pause',
        key: `privileged-${suffix}`,
      } as const;
      expect(await command(params)).toMatchObject({ action: 'pause' });
      return params;
    });
    await h.call('users_set', { email, attributes: { role: ['viewer'] } });
    await expect(command(pause)).rejects.toMatchObject({ remoteCode: 'access.denied' });
    await expect(
      command({ ...atRevision(state), action: 'cancel', key: 'read-only' }),
    ).rejects.toMatchObject({ remoteCode: 'access.denied' });
    const { engine } = h.running.application.services.runs;
    await engine.serial(async () => {
      group.humanOnly = 'review_cycle';
      group.status = 'needs_human';
      engine.save(state);
    });
    await atLatest('human_only state rejection', async (suffix) => {
      const resume = {
        ...atRevision(state),
        action: 'continue',
        key: `human-only-${suffix}`,
      } as const;
      try {
        await request(h.socket, 'run_operator', resume, 30_000, backup.user.id);
      } catch (error) {
        if (isStale(error)) throw error;
        expect(error).toMatchObject({ message: expect.stringMatching(/not available/) });
        return;
      }
      throw new Error('resumed a human-only group');
    });
    expect(group.humanOnly).toBe('review_cycle');
    expect(state.run.hold).toBe('paused');
  } finally {
    await h.close();
  }
});
