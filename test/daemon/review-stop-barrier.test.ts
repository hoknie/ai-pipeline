import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { request } from '../../src/presentation/ipc/client/index.ts';
import type { ObservationsView } from '../../src/feature/runs/types/index.ts';
import { finding } from '../feature/runs/review/helpers.ts';
import { alive, run, start, until } from './control-harness.ts';
import { settle, type Harness } from './harness.ts';
import { agentCalls, writerFor } from './implementation-continuation-helpers.ts';
import { controlledLaunch, type ControlledWriter } from './implementation-supervisor.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation, inputOptions, value, worker } from './managed-checks-helpers.ts';

vi.mock('../../src/feature/agents/services/supervisor.ts', async (original) => {
  const native = await original<typeof import('../../src/feature/agents/services/supervisor.ts')>();
  return {
    ...native,
    launchProcess: (...args: Parameters<typeof native.launchProcess>) =>
      controlledLaunch(native.launchProcess, ...args),
  };
});

const CONFIG = `swarm:
  max: 3
  specialists:
    coder: { name: Coder, runtime: codex }
    reviewer: { name: Reviewer, runtime: codex, permissions: read }
  pipelines:
    feature:
      steps:
        - { id: code, specialist: coder }
        - id: review
          specialist: reviewer
          on_reject: { goto: code, max_rounds: 3, review: {} }
      variants:
        changed:
          steps:
            code: { additional_prompt: Preserve the revised scope }
`;

it.each(['variant', 'cancel'] as const)(
  'waits for a managed CLI delayed SIGTERM exit before %s replacement',
  async (change) => {
    const h = await start(CONFIG);
    const termination = h.gate('termination');
    h.script({
      code: [
        { waitFor: h.gate('never-report'), terminateWaitFor: termination },
        { implementation: { files: [], resolutions: [], checks: [] } },
      ],
      review: [{ review: { findings: [], resolved: [] } }],
    });
    const id = await run(h);
    const calls = () =>
      readFileSync(join(h.fakeState, 'calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { pid: number; workerToken: string; home: string });
    await until('first CLI ready', () => existsSync(join(h.fakeState, 'count-g1-code')));
    const old = calls()[0]!;
    try {
      if (change === 'variant') await h.call('run_variant', { runId: id, variant: 'changed' });
      else {
        await h.call('cancel', { runId: id, group: 'g1' });
        await h.call('retry', { runId: id, group: 'g1' });
      }
      await until('SIGTERM acknowledged', () => existsSync(`${termination}.signalled`));
      await settle(h);
      expect(alive(old.pid)).toBe(true);
      expect(calls()).toHaveLength(1);
      expect(existsSync(old.home)).toBe(true);
      await expect(
        h.call('report', { token: old.workerToken, verdict: 'done', summary: 'Late report' }),
      ).rejects.toThrow();
    } finally {
      h.open('termination');
    }
    await h.waitFor(id, (view) => view.finished);
    expect(alive(old.pid)).toBe(false);
    expect(calls()).toHaveLength(3);
    expect(calls()[1]!.workerToken).not.toBe(old.workerToken);
  },
);

type GroupCancel = { runId: string; group: string; legacyGroup: true };

async function cancelAsActiveUser(h: Harness, params: GroupCancel) {
  const settings = join(h.environment.XDG_CONFIG_HOME!, 'aip');
  mkdirSync(settings, { recursive: true });
  writeFileSync(
    join(settings, 'settings.yaml'),
    'server: { enabled: true, public_url: "https://aip.example.com", default_role: viewer }\n',
  );
  const admin = async (email: string) => {
    const { url } = (await h.call('login_link_create', { email, admin: true })) as { url: string };
    const { user } = (await h.call('auth_link_login', { code: url.split('/auth/link/')[1]! })) as {
      user: { id: string };
    };
    return user.id;
  };
  const email = 'queued-cancel@example.test';
  const disabled = await admin(email);
  const active = await admin('active-cancel@example.test');
  const { engine, requests, effects, states } = h.running.application.services.runs;
  const release = Promise.withResolvers<void>();
  const enqueued = Promise.withResolvers<void>();
  const held = engine.serial(() => release.promise);
  const event = requests.event.bind(requests);
  const acceptedByIngress = vi.spyOn(requests, 'event').mockImplementationOnce((...args) => {
    const pending = event(...args);
    enqueued.resolve();
    return pending;
  });
  const performed = vi.spyOn(effects, 'perform');
  const cancel = (id: string) => request(h.socket, 'cancel', params, 30_000, id);
  const queued = cancel(disabled);
  // Attach a rejection handler immediately; the queue is released only after the account change.
  void queued.catch(() => undefined);
  const review = states.get(params.runId).groups[0]!.attempts.at(-1)!;
  const stopCount = () =>
    performed.mock.calls
      .flatMap(([, batch]) => batch)
      .filter(
        (effect) =>
          effect.kind === 'stop_attempt' &&
          effect.group === params.group &&
          effect.seq === review.seq,
      ).length;
  try {
    await Promise.race([
      enqueued.promise,
      queued.then(() => {
        throw new Error('Cancel bypassed the held queue');
      }),
    ]);
    await h.call('users_disable', { email });
    release.resolve();
    await expect(queued).rejects.toMatchObject({ remoteCode: 'access.denied' });
    expect(await h.call('group', { runId: params.runId, group: params.group })).toMatchObject({
      status: 'running',
    });
    expect(stopCount()).toBe(0);
    await cancel(active);
    expect(stopCount()).toBe(1);
  } finally {
    release.resolve();
    await held;
    await queued.catch(() => undefined);
    acceptedByIngress.mockRestore();
    performed.mockRestore();
  }
}

async function cancelPendingCode(h: Harness, params: GroupCancel) {
  const { runId, group } = params;
  const { engine, states } = h.running.application.services.runs;
  await engine.serial(() => engine.apply(states.get(runId), { kind: 'hold', hold: 'frozen' }));
  const review = agentCalls(h).find((call) => call.step === 'review')!;
  await h.call('report', {
    token: review.workerToken,
    verdict: 'rejected',
    summary: 'Needs repair',
    feedback: 'One criterion needs another attempt',
    review: { findings: [finding()], resolved: [] },
  });
  h.open('review');
  await until(
    'review returned to code, with issuance held',
    () => states.get(runId).groups[0]?.status === 'queued',
  );
  expect((await h.status(runId)).groups[0]).toMatchObject({ step: 'review' });
  expect(await h.call('group', { runId, group })).toMatchObject({
    cancelRoute: 'operator',
    singleUnit: { stepId: 'code' },
  });
  await expect(h.call('cancel', params)).rejects.toThrow(/requires managed cancellation/);
  const scope = { runId, group, step: 'code' };
  const { managed } = (await h.call('run_observations', scope)) as ObservationsView;
  expect(managed?.actions).toEqual(['cancel']);
  expect(
    ((await h.call('run_observations', { ...scope, step: 'review' })) as ObservationsView).managed,
  ).toBeUndefined();
  await h.call('run_operator', {
    ...scope,
    action: 'cancel',
    key: 'pending-code-cancel',
    expectedRevision: managed!.revision,
  });
}

it.each([
  [
    'P9-02/P9-23: guarded legacy group Cancel on running review requires current authorization',
    cancelAsActiveUser,
  ],
  ['P9-18: a real return queues managed code but leaves review as the last row', cancelPendingCode],
] as const)('%s', async (_label, cancelCurrent) => {
  const fixture = await executionFixture(undefined, null, {
    now: () => 1_000_000,
    environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
  });
  const { h } = fixture;
  let agent: Awaited<ReturnType<typeof worker>> | undefined;
  let writer: ControlledWriter | undefined;
  try {
    const { state, group, attempt, token } = await heldImplementation(h, 1, true);
    writer = writerFor(h, 0);
    const target = { runId: state.run.id, group: group.slug };
    const cancel = { ...target, legacyGroup: true as const };
    expect(await h.call('group', target)).toMatchObject({
      status: 'running',
      cancelRoute: 'operator',
    });
    await expect(h.call('cancel', cancel)).rejects.toThrow(/requires managed cancellation/);
    expect(group.status).toBe('running');

    writeFileSync(join(inputOptions(h, state, group).worktree, 'candidate.txt'), 'candidate\n');
    agent = await worker(h, token);
    const { receiptId } = value<{ receiptId: string }>(
      await agent.call('request', {
        checkId: 'gate',
        singleUnit: attempt.input.singleUnit,
      }),
    );
    await fixture.finish(0, 0);
    await until('final check released', () => fixture.releases === 1);
    h.script({ review: [{ waitFor: h.gate('review'), noReport: true }] });
    await h.call('report', {
      token,
      singleUnit: attempt.input.singleUnit!,
      verdict: 'done',
      summary: 'Checked candidate',
      implementation: { files: ['candidate.txt'], resolutions: [], checks: [{ receiptId }] },
    });
    h.open('implementation');
    await until('implementation CLI exits', () => writer!.cliExited);
    const current = () => h.running.application.services.runs.states.get(target.runId).groups[0]!;
    const readCode = async (seq?: number) =>
      (
        (await h.call('run_observations', {
          ...target,
          step: 'code',
          ...(seq === undefined ? {} : { attempt: seq }),
        })) as ObservationsView
      ).managed;
    expect(state.run.implementationContinuation).toBeNull();
    await until('daemon records deferred exit', () =>
      Boolean(
        current().singleUnit?.admissions.find((item) => item.attemptSeq === attempt.seq)
          ?.pendingExit,
      ),
    );
    expect(await readCode()).toMatchObject({ reasonCode: 'awaiting-writer-exit' });
    await writer.proveExit();
    await until(
      'accepted code hands off to running review',
      () =>
        current().attempts.at(-1)?.status === 'running' &&
        agentCalls(h).some((call) => call.step === 'review'),
    );
    const accepted = current().attempts.find((item) => item.seq === attempt.seq)?.report;
    expect(accepted?.handoff).toBe('accepted');
    expect(await readCode()).not.toHaveProperty('reasonCode');
    const handoff = (await readCode(attempt.seq))?.units[0]?.handoff;
    expect(handoff?.seq).toBe(attempt.seq);
    expect(handoff?.paths).toContain('candidate.txt');
    expect(handoff?.paths).toEqual(accepted?.submission?.paths);
    expect(await h.call('group', target)).toMatchObject({
      status: 'running',
      cancelRoute: 'legacy',
    });
    await cancelCurrent(h, cancel);
    await until('group cancelled via the current route', () => current().status === 'cancelled');
  } finally {
    try {
      await agent?.close();
    } finally {
      try {
        await writer?.proveExit();
      } finally {
        await h.close();
      }
    }
  }
});
