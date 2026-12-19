import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { singleUnitScope, type ObservationsView } from '../../src/feature/runs/types/index.ts';
import { rejected } from '../../src/platform/errors/index.ts';
import { request } from '../../src/presentation/ipc/client/index.ts';
import { until } from './harness.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation, value, worker } from './managed-checks-helpers.ts';

async function terminalCheck() {
  const fixture = await executionFixture(undefined, null, { now: () => 1_000_000 });
  const { h } = fixture;
  try {
    const held = await heldImplementation(h, 1, true);
    const { state, group, attempt, token } = held;
    const agent = await worker(h, token);
    try {
      const { receiptId } = value<{ receiptId: string }>(
        await agent.call('request', {
          checkId: 'gate',
          singleUnit: singleUnitScope(state, group, attempt),
        }),
      );
      await fixture.finish(0, 0);
      await until(
        'sealed check and persisted usage',
        () =>
          state.verificationReceipts?.[0]?.status === 'passed' &&
          fixture.releases === 1 &&
          attempt.usage?.inputTokens === 5,
      );
      return {
        fixture,
        h,
        ...held,
        receiptId,
        scope: { runId: state.run.id, group: group.slug, step: 'code' },
        services: h.running.application.services,
      };
    } finally {
      await agent.close();
    }
  } catch (error) {
    await h.close();
    throw error;
  }
}

function serverMode(h: Awaited<ReturnType<typeof terminalCheck>>['h']) {
  const dir = join(String(h.environment.XDG_CONFIG_HOME), 'aip');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'settings.yaml'),
    'server: { enabled: true, public_url: "https://aip.example.com", default_role: viewer }\n',
  );
  return dir;
}

it('P9-03: reloads policy for a live sample, and discards a page if the reader was disabled during I/O', async () => {
  const { h, attempt, receiptId, scope, services } = await terminalCheck();
  try {
    const dir = serverMode(h);
    writeFileSync(
      join(dir, 'access.yaml'),
      'rules:\n  - id: no-read\n    effect: deny\n    actions: [run.read]\n    subject: { groups: [restricted] }\n',
    );
    const email = 'racing-reader@example.test';
    const users = services.identity.users;
    users.ensure('backup@example.test', null, true);
    const user = users.ensure(email, null, true);
    const observe = () => request(h.socket, 'run_observations', scope, 30_000, user.id);
    const page = () =>
      request(
        h.socket,
        'run_check_output',
        {
          ...scope,
          attempt: attempt.seq,
          receiptId,
          stream: 'stdout',
          offset: 0,
          limit: 5,
        },
        30_000,
        user.id,
      );

    expect(await observe()).toMatchObject({
      managed: { actions: expect.arrayContaining(['rerun']), checks: [{ rerunnable: true }] },
    });
    const verification = services.runs.verification;
    const live = verification.operatorLiveDiff.bind(verification);
    const snapshot = vi.spyOn(verification, 'operatorLiveDiff');
    snapshot.mockImplementationOnce(async (...args) => {
      const result = await live(...args);
      users.setAttributes(email, { role: ['viewer'] });
      return result;
    });
    expect(await observe()).toMatchObject({
      managed: { actions: [], checks: [{ rerunnable: false }] },
    });
    snapshot.mockImplementationOnce(async (...args) => {
      const result = await live(...args);
      expect(result).toBeDefined();
      users.setAttributes(email, { groups: ['restricted'] });
      return result;
    });
    await expect(observe()).rejects.toMatchObject({ remoteCode: 'access.denied' });

    users.setAttributes(email, { groups: [] });
    expect(await page()).toMatchObject({ base64: expect.any(String) });
    const logs = services.verificationLogs;
    const bytes = logs.page.bind(logs);
    vi.spyOn(logs, 'page').mockImplementationOnce(async (...args) => {
      const result = await bytes(...args);
      users.disable(email);
      return result;
    });
    await expect(page()).rejects.toMatchObject({ remoteCode: 'access.denied' });
  } finally {
    vi.restoreAllMocks();
    await h.close();
  }
});

it('P9-06: releases an unused log after a preparation refusal or failed receipt write', async () => {
  const { h, fixture, state, scope, receiptId, services } = await terminalCheck();
  try {
    const logs = services.verificationLogs;
    const allocate = logs.begin.bind(logs);
    const begin = vi.spyOn(logs, 'begin');
    const { states } = services.runs;
    serverMode(h);
    const email = 'rerun-operator@example.test';
    const users = services.identity.users;
    users.ensure('backup@example.test', null, true);
    const user = users.ensure(email, null, true);
    const run = (key: string) =>
      request(
        h.socket,
        'run_operator',
        {
          ...scope,
          action: 'rerun',
          previousReceipt: receiptId,
          reason: 'Recheck',
          key,
          expectedRevision: state.revision!,
        },
        30_000,
        user.id,
      );
    let orphan: string;
    begin.mockImplementationOnce(async (...args) => {
      orphan = await allocate(...args);
      users.setAttributes(email, { role: ['viewer'] });
      return orphan;
    });
    await expect(run('revoked-after-allocation')).rejects.toMatchObject({
      remoteCode: 'access.denied',
    });
    await expect(logs.append(orphan!, 'stdout', Buffer.from('unused'))).rejects.toThrow(
      /not available/,
    );
    expect(state.verificationReceipts).toHaveLength(1);

    users.setAttributes(email, { role: ['admin'] });
    begin.mockImplementationOnce(async (...args) => {
      orphan = await allocate(...args);
      const write = states.write.bind(states);
      vi.spyOn(states, 'write').mockImplementation((...args) => {
        if (args[1]?.acknowledgment.action === 'rerun') throw rejected('fixture write rejected');
        return write(...args);
      });
      return orphan;
    });
    const previousOrphan = orphan!;
    await expect(run('save-refused')).rejects.toThrow(/fixture write rejected/);
    expect(orphan!).not.toBe(previousOrphan);
    await expect(logs.append(orphan!, 'stdout', Buffer.from('unused'))).rejects.toThrow(
      /not available/,
    );
    expect(state.verificationReceipts).toHaveLength(1);
    expect(fixture.starts).toBe(1);
  } finally {
    vi.restoreAllMocks();
    await h.close();
  }
});

it('P9-14/15: keeps measured usage and supersession, but does not authorize rerun with a raced view', async () => {
  const { h, fixture, state, attempt, scope, receiptId, services } = await terminalCheck();
  try {
    const read = (seq?: number) =>
      h.call('run_observations', {
        ...scope,
        ...(seq === undefined ? {} : { attempt: seq }),
      }) as Promise<ObservationsView>;
    const revision = state.run.singleUnit!.planRevision;
    await until(
      'saved observation counters, not legacy usage',
      () =>
        attempt.observations?.activity.input_tokens === 5 &&
        attempt.observations.activity.output_tokens === 7,
    );
    expect((await read(attempt.seq)).managed).toMatchObject({
      historical: true,
      planRevision: revision,
      actions: [],
      time: { inputTokens: 5, outputTokens: 7 },
    });
    delete state.run.progressObservations;
    expect(attempt.usage).toMatchObject({ inputTokens: 5, outputTokens: 7 });
    expect((await read(attempt.seq)).managed).toMatchObject({
      historical: true,
      planRevision: revision,
      time: { inputTokens: null, outputTokens: null, activeMs: null },
    });
    const ack = (await h.call('run_operator', {
      ...scope,
      action: 'rerun',
      previousReceipt: receiptId,
      reason: 'Repeat',
      key: 'repeat-check',
      expectedRevision: state.revision!,
    })) as { receiptId: string };
    await fixture.finish(1, 0);
    await until('sealed rerun', () => fixture.releases === 2);
    const stable = (await read()).managed!;
    expect(stable.checks.find((check) => check.id === ack.receiptId)?.rerunnable).toBe(true);
    const verification = services.runs.verification;
    const checks = verification.operatorChecks.bind(verification);
    vi.spyOn(verification, 'operatorChecks').mockImplementationOnce(async (...args) => {
      const result = await checks(...args);
      await services.runs.engine.serial(async () => services.runs.engine.save(state));
      return result;
    });
    expect((await read()).managed).toMatchObject({
      actions: [],
      checks: [
        { id: ack.receiptId, freshness: 'unknown', rerunnable: false },
        { id: receiptId, freshness: 'stale', rerunnable: false },
      ],
    });
  } finally {
    vi.restoreAllMocks();
    await h.close();
  }
});
