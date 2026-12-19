import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation, inputOptions, value, worker } from './managed-checks-helpers.ts';
import type {
  WorkerCheckResult,
  WorkerCheckStatus,
} from '../../src/feature/runs/types/verification/worker.ts';
import { until } from './harness.ts';
import { CONFIG } from '../feature/runs/review/helpers.ts';

it.each([
  { label: 'late zero exit', late: true, exitCode: 0, status: 'interrupted' },
  { label: 'missing exit code', late: false, exitCode: null, status: 'unknown' },
  { label: 'on-time zero exit', late: false, exitCode: 0, status: 'passed' },
])(
  'worker gate distinguishes $label from a reusable success',
  async ({ late, exitCode, status }) => {
    let now = Date.now();
    const fixture = await executionFixture(undefined, null, { now: () => now });
    const { h } = fixture;
    let client: Awaited<ReturnType<typeof worker>> | undefined;
    try {
      const { state, attempt, token } = await heldImplementation(h);
      client = await worker(h, token);
      const args = { checkId: 'gate' };
      const { receiptId } = value<WorkerCheckResult>(await client.call('request', args));
      await until('check executor started', () => fixture.starts === 1);
      const deadline = state.verificationReceipts![0]!.managed!.deadline;
      if (late) now = deadline;
      await fixture.finish(0, exitCode);
      await until('check receipt completed', () => !!state.verificationReceipts?.[0]?.completion);
      expect(state.verificationReceipts![0]!.completion).toMatchObject({
        exitCode,
        timedOut: late,
        cancelled: false,
        logComplete: true,
      });
      expect(value<WorkerCheckStatus>(await client.call('status', { receiptId }))).toMatchObject({
        status,
        exitCode,
      });
      const report = h.call('report', {
        token,
        verdict: 'done',
        summary: 'Submit the observed check result',
        implementation: { files: [], resolutions: [], checks: [{ receiptId }] },
      });
      if (status === 'passed') {
        await report;
        expect(attempt.report?.implementation?.checks).toEqual([{ receiptId }]);
      } else {
        await expect(report).rejects.toThrow(/passed|fresh|unknown|interrupted/i);
        expect(attempt.report).toBeNull();
        expect(value<WorkerCheckResult>(await client.call('request', args))).toEqual({
          receiptId,
          status,
        });
      }
      expect(fixture.starts).toBe(1);
    } finally {
      await client?.close();
      await h.close();
    }
  },
  30_000,
);

it('recovery attempts every independent owner and keeps dispatch closed after any failure', async () => {
  const fixture = await executionFixture();
  const { h, execution } = fixture;
  try {
    const { state } = await heldImplementation(h, 2);
    const { verification, checks, engine } = h.running.application.services.runs;
    const ids: string[] = [];
    for (const group of state.groups) {
      const attempt = group.attempts.at(-1)!;
      const begun = await verification.begin(
        {
          runId: state.run.id,
          groupId: group.slug,
          attemptSeq: attempt.seq,
          generation: attempt.generation,
          checkId: 'gate',
          invocationId: group.slug,
          eventId: `start:${group.slug}`,
        },
        inputOptions(h, state, group),
        { secrets: [], redactionSafe: true },
        {},
      );
      ids.push(begun.id);
    }
    const reconciled: string[] = [];
    execution.reconcile = async (receipt) => {
      reconciled.push(receipt.id);
      if (receipt.id === ids[0]) throw new Error('first owner unavailable');
    };
    engine.reconciling = true;
    await expect(checks.recover()).rejects.toThrow('managed check recovery failed');
    expect(reconciled).toEqual(ids);
    expect(state.verificationReceipts!.map((receipt) => receipt.status)).toEqual([
      'running',
      'interrupted',
    ]);
    expect(engine.reconciling).toBe(true);
    const naming = vi.spyOn(h.running.application.services.runs.effects, 'nameRun');
    await expect(
      h.running.application.services.runs.requests.create(
        { repository: h.repo, task: 'new during recovery', pipeline: 'feature' },
        [],
        { id: 'recovery-fixture', number: 2 },
      ),
    ).rejects.toThrow('new runs are closed');
    expect(naming).not.toHaveBeenCalled();
    expect(fixture.starts).toBe(0);
  } finally {
    await h.close();
  }
}, 30_000);

it('legacy workers are directed to the shell/report path without fabricated receipts', async () => {
  const fixture = await executionFixture(CONFIG);
  const { h } = fixture;
  try {
    const { state, token } = await heldImplementation(h);
    await expect(h.call('worker_check_request', { token, checkId: 'gate' })).rejects.toThrow(
      /legacy.*shell\/report.*without receipts/i,
    );
    expect(state.verificationReceipts ?? []).toEqual([]);
    expect(fixture.starts).toBe(0);
  } finally {
    await h.close();
  }
}, 30_000);

it('a saved reservation reaches its executor even if scheduling unrelated work would fail', async () => {
  const fixture = await executionFixture();
  const { h } = fixture;
  let schedule: ReturnType<typeof vi.spyOn> | undefined;
  try {
    const { state, token } = await heldImplementation(h);
    const { checks, engine } = h.running.application.services.runs;
    schedule = vi.spyOn(engine, 'schedule').mockRejectedValue(new Error('unrelated scheduler'));
    const first = await checks.request({ token, checkId: 'gate' });
    await until('reserved executor starts', () => fixture.starts === 1);
    expect(await checks.request({ token, checkId: 'gate' })).toEqual(first);
    await fixture.finish(0, 0);
    await until('terminal receipt', () => Boolean(state.verificationReceipts?.[0]?.completion));
    // Agent lifecycle timers may independently call schedule while this test is
    // awaiting I/O. The invariant is that its failure cannot strand this intent,
    // not that the entire daemon stops scheduling unrelated work.
    expect(fixture.starts).toBe(1);
  } finally {
    schedule?.mockRestore();
    await h.close();
  }
}, 30_000);

it('production recovery preserves durable exit facts, never resamples or dispatches', async () => {
  const fixture = await executionFixture();
  const { h } = fixture;
  try {
    const { state, group, attempt } = await heldImplementation(h);
    const { verification, engine } = h.running.application.services.runs;
    const begun = await verification.begin(
      {
        runId: state.run.id,
        groupId: group.slug,
        attemptSeq: attempt.seq,
        generation: attempt.generation,
        checkId: 'gate',
        invocationId: 'recover-observed',
        eventId: 'recover-start',
      },
      inputOptions(h, state, group),
      { secrets: [], redactionSafe: true },
      {},
    );
    const facts = {
      eventId: 'observed-exit',
      endedAt: Date.now(),
      exitCode: 17,
      signal: null,
      timedOut: false,
      cancelled: false,
    };
    await engine.serial(() =>
      engine.apply(state, {
        kind: 'verification_observed',
        id: begun.id,
        scope: state.verificationReceipts![0]!,
        observation: { facts, losses: [] },
      }),
    );
    await h.restart();
    const recovered = h.running.application.services.runs.states.get(state.run.id);
    expect(fixture.reconciled).toEqual([begun.id]);
    expect(recovered.verificationReceipts![0]).toMatchObject({
      status: 'interrupted',
      observation: { facts },
      completion: {
        ...facts,
        after: null,
        logComplete: false,
      },
    });
    expect(fixture.starts).toBe(0);
  } finally {
    await h.close();
  }
}, 30_000);

it('failed observation persistence rolls back memory and retry cannot sample new inputs', async () => {
  const fixture = await executionFixture();
  const { h } = fixture;
  let write: ReturnType<typeof vi.spyOn> | undefined;
  try {
    const { state, group, attempt } = await heldImplementation(h);
    const { verification, states } = h.running.application.services.runs;
    const options = inputOptions(h, state, group);
    const begun = await verification.begin(
      {
        runId: state.run.id,
        groupId: group.slug,
        attemptSeq: attempt.seq,
        generation: attempt.generation,
        checkId: 'gate',
        invocationId: 'failed-write',
        eventId: 'failed-start',
      },
      options,
      { secrets: [], redactionSafe: true },
      {},
    );
    const facts = {
      eventId: 'failed-write-exit',
      endedAt: Date.now(),
      exitCode: 0,
      signal: null,
      timedOut: false,
      cancelled: false,
    };
    const save = states.write.bind(states);
    write = vi.spyOn(states, 'write').mockImplementation((candidate, command) => {
      // A concurrent fake-worker update must not consume the fault intended for this receipt.
      const saved = candidate.verificationReceipts?.find((receipt) => receipt.id === begun.id);
      if (candidate.run.id === state.run.id && saved?.observation?.facts.eventId === facts.eventId)
        throw new Error('disk full');
      save(candidate, command);
    });
    await expect(verification.finish(state.run.id, begun.id, facts, options)).rejects.toThrow(
      'disk full',
    );
    expect(state.verificationReceipts![0]!.observation).toBeUndefined();
    write.mockRestore();
    writeFileSync(
      join(options.worktree, 'changed-after-exit.ts'),
      'export const changed = true;\n',
    );
    await verification.finish(state.run.id, begun.id, facts, options);
    expect(state.verificationReceipts![0]!.completion?.after).toBeNull();
    expect(state.verificationReceipts![0]!.status).not.toBe('passed');
  } finally {
    write?.mockRestore();
    await h.close();
  }
}, 30_000);
