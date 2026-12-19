import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { singleUnitScope } from '../../src/feature/runs/types/index.ts';
import type {
  WorkerCheckResult,
  WorkerCheckStatus,
} from '../../src/feature/runs/types/verification/worker.ts';

import { CONFIG } from '../feature/runs/review/helpers.ts';
import { harness, until } from './harness.ts';
import { executionFixture } from './managed-checks-execution.ts';
import {
  heldImplementation,
  inputOptions,
  managedConfig,
  text,
  value,
  worker,
  type Worker,
} from './managed-checks-helpers.ts';

interface Page {
  base64: string;
  nextOffset: number;
  eof: boolean;
  complete: boolean;
}

async function readStream(client: Worker, receiptId: string, stream: 'stdout' | 'stderr') {
  const chunks: Buffer[] = [];
  let offset = 0;
  for (let pages = 0; pages < 100; pages += 1) {
    const args = { receiptId, stream, offset, limit: 7 };
    const page = value<Page>(await client.call('read_output', args));
    expect(value<Page>(await client.call('read_output', args))).toEqual(page);
    const bytes = Buffer.from(page.base64, 'base64');
    expect(page.nextOffset).toBe(offset + bytes.length);
    expect(page.complete).toBe(true);
    chunks.push(bytes);
    offset = page.nextOffset;
    if (page.eof) {
      const end = value<Page>(await client.call('read_output', { ...args, offset }));
      expect(end).toMatchObject({ base64: '', nextOffset: offset, eof: true });
      return Buffer.concat(chunks).toString('utf8');
    }
    expect(bytes.length).toBeGreaterThan(0);
  }
  throw new Error('saved output did not reach eof');
}

describe('managed checks through worker MCP and the daemon', () => {
  it('P10-R08: legacy required_checks still accepts only the old evidence form', async () => {
    const f = await executionFixture(CONFIG);
    const { h } = f;
    try {
      const { state, group, attempt, token } = await heldImplementation(h);
      h.script({ review: [{ waitFor: h.gate('review'), noReport: true }] });
      const report = (checks: { command: string; result: 'passed'; evidence: string }[]) =>
        h.call('report', {
          token,
          verdict: 'done',
          summary: 'Legacy evidence for the original contract',
          implementation: { files: ['lib.ts'], resolutions: [], checks },
        });
      await expect(report([])).rejects.toThrow(/required|npm run check/);
      expect(attempt.report).toBeNull();
      const checks = [
        { command: 'npm run check', result: 'passed' as const, evidence: 'Fake gate passed' },
      ];
      await report(checks);
      h.open('implementation');
      await until(
        'ordinary reviewer receives the accepted report',
        () => group.attempts.at(-1)?.stepId === 'review',
      );
      expect(group.attempts.at(-1)?.input.review?.implementation?.checks).toEqual(checks);
      expect(state.run.verificationPolicy).toBeFalsy();
      expect(state.verificationReceipts ?? []).toEqual([]);
      expect(f.starts).toBe(0);
    } finally {
      await h.close();
    }
  });
  it('P10-R05: scoped cancel interrupts A without retiring the simultaneously active check in B', async () => {
    const f = await executionFixture(undefined, null, { now: () => 1_000_000 });
    const { h } = f;
    const clients: Worker[] = [];
    try {
      const { state, tokens } = await heldImplementation(h, 2, true);
      const [a, b] = state.groups;
      const [left, right] = [a!, b!];
      expect(inputOptions(h, state, left).worktree).not.toBe(
        inputOptions(h, state, right).worktree,
      );
      const ids: string[] = [];
      for (const [index, group] of [left, right].entries()) {
        const client = await worker(h, tokens[index]!);
        clients.push(client);
        const singleUnit = singleUnitScope(state, group, group.attempts.at(-1)!);
        ids.push(
          value<WorkerCheckResult>(await client.call('request', { checkId: 'gate', singleUnit }))
            .receiptId,
        );
        await until('each group check actually started', () => f.starts === index + 1);
      }
      const [leftId, rightId] = [ids[0]!, ids[1]!];
      expect(leftId).not.toBe(rightId);
      const foreign = await clients[1]!.call('read_output', {
        receiptId: leftId,
        stream: 'stdout',
        offset: 0,
        limit: 4,
      });
      expect(foreign.isError).toBe(true);
      const rightBudget = structuredClone(right.singleUnit);
      await h.call('cancel', { runId: state.run.id, group: left.slug });
      await until(
        'A check interrupted',
        () =>
          state.verificationReceipts?.find((one) => one.id === leftId)?.status === 'interrupted',
      );
      expect((await clients[0]!.call('status', { receiptId: leftId })).isError).toBe(true);
      expect(
        value<WorkerCheckStatus>(await clients[1]!.call('status', { receiptId: rightId })).status,
      ).toBe('running');
      expect(right.singleUnit).toEqual(rightBudget);
      await f.finish(1, 0);
      await until(
        'B publishes its own termination',
        () => state.verificationReceipts?.find((one) => one.id === rightId)?.status === 'passed',
      );
      expect(await readStream(clients[1]!, rightId, 'stdout')).toBe(f.stdout);
      expect(left.status).toBe('cancelled');
      expect(right.status).toBe('running');
      expect(f.starts).toBe(2);
      expect(f.aborts).toBe(1);
    } finally {
      try {
        await Promise.all(clients.map((client) => client.close()));
      } finally {
        await h.close();
      }
    }
  }, 30_000);

  it.each(['cancel', 'restart'] as const)(
    '%s drains a running check without restoring its worker token or spawning again',
    async (mode) => {
      const fixture = await executionFixture();
      const { h } = fixture;
      let client: Worker | undefined;
      try {
        const { state, token } = await heldImplementation(h);
        client = await worker(h, token);
        const { receiptId } = value<WorkerCheckResult>(
          await client.call('request', { checkId: 'gate' }),
        );
        await until('running check before lifecycle event', () => fixture.starts === 1);
        if (mode === 'restart') await h.restart();
        else await h.call('cancel', { runId: state.run.id });
        await until('interrupted check after physical cleanup', () =>
          Boolean(
            h.running.application.services.runs.states.get(state.run.id).verificationReceipts?.[0]
              ?.completion,
          ),
        );
        const reopened = h.running.application.services.runs.states.get(state.run.id);
        expect(reopened.verificationReceipts).toHaveLength(1);
        expect(reopened.verificationReceipts![0]).toMatchObject({
          id: receiptId,
          status: 'interrupted',
          completion: { exitCode: null },
        });
        await until('executor lease release', () => fixture.releases === 1);
        expect(fixture.aborts).toBe(1);
        expect(fixture.starts).toBe(1);
        // Startup rechecks durable ownership even for a terminal receipt: exit persistence
        // alone cannot prove a crash-surviving input lease was released. This is not a start.
        expect(fixture.reconciled).toEqual(mode === 'restart' ? [receiptId] : []);
        for (const [operation, args] of [
          ['request', { checkId: 'gate' }],
          ['status', { receiptId }],
          ['read_output', { receiptId, stream: 'stdout', offset: 0, limit: 7 }],
        ] as const) {
          const denied = await client.call(operation, args);
          expect(denied.isError).toBe(true);
          expect(text(denied)).toMatch(/token|expired|authoriz/i);
        }
        expect(fixture.starts).toBe(1);
      } finally {
        await client?.close();
        await h.close();
      }
    },
    30_000,
  );

  it.each(['unlaunched', 'observed-failure'] as const)(
    'reconciles a durable %s intent on restart without respawn or renewed token authority',
    async (mode) => {
      const fixture = await executionFixture();
      const { h } = fixture;
      let client: Worker | undefined;
      try {
        const { state, group, attempt, token } = await heldImplementation(h);
        client = await worker(h, token);
        const begun = await h.running.application.services.runs.verification.begin(
          {
            runId: state.run.id,
            groupId: group.slug,
            attemptSeq: attempt.seq,
            generation: attempt.generation,
            checkId: 'gate',
            invocationId: 'durable-unlaunched-intent',
            eventId: 'durable-unlaunched-start',
          },
          inputOptions(h, state, group),
          { secrets: [], redactionSafe: true },
          {},
        );
        expect(state.verificationReceipts![0]).toMatchObject({
          status: 'running',
          managed: { ordinal: 1 },
        });
        expect(fixture.starts).toBe(0);
        if (mode === 'observed-failure') {
          const receipt = state.verificationReceipts![0]!;
          const engine = h.running.application.services.runs.engine;
          await engine.serial(() =>
            engine.apply(state, {
              kind: 'verification_observed',
              id: begun.id,
              scope: receipt,
              observation: {
                facts: {
                  eventId: 'physical-failed-exit',
                  endedAt: Date.now(),
                  exitCode: 1,
                  signal: null,
                  timedOut: false,
                  cancelled: false,
                  failureFingerprint: { parser: 1, digest: 'a'.repeat(64) },
                },
                losses: [],
              },
            }),
          );
        }
        await h.restart();
        const reopened = h.running.application.services.runs.states.get(state.run.id);
        expect(fixture.reconciled).toEqual([begun.id]);
        expect(fixture.starts).toBe(0);
        expect(reopened.verificationReceipts).toHaveLength(1);
        expect(reopened.verificationReceipts![0]).toMatchObject({
          id: begun.id,
          status: 'interrupted',
          managed: { ordinal: 1 },
          completion: {
            exitCode: mode === 'unlaunched' ? null : 1,
            cancelled: mode === 'unlaunched',
            logDigest: null,
            logComplete: false,
            ...(mode === 'observed-failure'
              ? { failureFingerprint: { parser: 1, digest: 'a'.repeat(64) } }
              : {}),
          },
        });
        for (const [operation, args] of [
          ['request', { checkId: 'gate' }],
          ['status', { receiptId: begun.id }],
          ['read_output', { receiptId: begun.id, stream: 'stdout', offset: 0, limit: 7 }],
        ] as const) {
          expect((await client.call(operation, args)).isError).toBe(true);
        }
        await h.restart();
        expect(fixture.reconciled).toEqual([begun.id, begun.id]);
        expect(
          h.running.application.services.runs.states.get(state.run.id).verificationReceipts,
        ).toEqual(reopened.verificationReceipts);
        expect(fixture.starts).toBe(0);
      } finally {
        await client?.close();
        await h.close();
      }
    },
    30_000,
  );

  it.each(['unknown-check', 'read-only', 'not-allowlisted', 'runtime-gap'] as const)(
    'rejects %s before starting an executor or reserving budget',
    async (mode) => {
      const config =
        mode === 'read-only'
          ? managedConfig.replace(
              'allow_commands: [npm run check]',
              'permissions: read, allow_commands: [npm run check]',
            )
          : mode === 'not-allowlisted'
            ? managedConfig.replace('allow_commands: [npm run check]', 'allow_commands: [npm test]')
            : managedConfig;
      const fixture = await executionFixture(
        config,
        mode === 'runtime-gap' ? 'opaque runtime cannot contain descendants' : null,
      );
      const { h } = fixture;
      let client: Worker | undefined;
      try {
        const { state, token } = await heldImplementation(h);
        client = await worker(h, token);
        const denied = await client.call('request', {
          checkId: mode === 'unknown-check' ? 'npm run arbitrary' : 'gate',
        });
        expect(denied.isError).toBe(true);
        expect(text(denied)).toMatch(
          mode === 'runtime-gap' ? /capability gap/i : /catalog|permissions|allow_commands/i,
        );
        expect(state.verificationReceipts ?? []).toEqual([]);
        expect(fixture.starts).toBe(0);
      } finally {
        await client?.close();
        await h.close();
      }
    },
    30_000,
  );

  it('deduplicates requests, reads failure without execution, reruns deliberately and requires a fresh final', async () => {
    const fixture = await executionFixture();
    const { h } = fixture;
    let client: Worker | undefined;
    try {
      const { state, group, attempt, token } = await heldImplementation(h);
      client = await worker(h, token);
      const current = client;
      const request = async (rerun?: { previousId: string; reason: string }) =>
        value<WorkerCheckResult>(
          await current.call('request', { checkId: 'gate', ...(rerun ? { rerun } : {}) }),
        );
      const status = async (receiptId: string) =>
        value<WorkerCheckStatus>(await current.call('status', { receiptId }));
      const terminal = async (receiptId: string) => {
        await until(
          'published check output',
          async () => (await status(receiptId)).outputAvailable,
        );
        return status(receiptId);
      };
      const [first, concurrent] = await Promise.all([request(), request()]);
      expect(concurrent.receiptId).toBe(first.receiptId);
      expect(first.status).toBe('running');
      await until('one managed executor', () => fixture.starts === 1);
      expect(state.verificationReceipts).toHaveLength(1);
      expect(state.verificationReceipts![0]!.managed?.ordinal).toBe(1);
      const prematureRerun = await current.call('request', {
        checkId: 'gate',
        rerun: { previousId: first.receiptId, reason: 'Must not overlap a running check' },
      });
      expect(prematureRerun.isError).toBe(true);
      expect(await status(first.receiptId)).toMatchObject({
        status: 'running',
        outputAvailable: false,
      });
      const unpublished = await current.call('read_output', {
        receiptId: first.receiptId,
        stream: 'stdout',
        offset: 0,
        limit: 7,
      });
      expect(unpublished.isError).toBe(true);
      expect(text(unpublished)).toMatch(/not.*published|not.*ready|status/i);
      await fixture.finish(0, 1);
      expect(await terminal(first.receiptId)).toMatchObject({
        status: 'failed',
        exitCode: 1,
        outputAvailable: true,
      });
      expect(await readStream(current, first.receiptId, 'stdout')).toBe(fixture.stdout);
      expect(await readStream(current, first.receiptId, 'stderr')).toBe(fixture.stderr);
      expect((await request()).receiptId).toBe(first.receiptId);
      expect(fixture.starts).toBe(1);
      const rerun = { previousId: first.receiptId, reason: 'Confirm an intermittent failure' };
      const [second, replay] = await Promise.all([request(rerun), request(rerun)]);
      expect(second.receiptId).not.toBe(first.receiptId);
      expect(replay.receiptId).toBe(second.receiptId);
      await fixture.finish(1, 0);
      const secondStatus = await terminal(second.receiptId);
      expect(secondStatus.freshness).toEqual({ status: 'fresh', reasons: [] });
      expect(secondStatus).toMatchObject({
        status: 'passed',
        freshness: { status: 'fresh' },
      });
      expect(fixture.starts).toBe(2);
      expect(state.verificationReceipts).toHaveLength(2);
      expect(state.verificationReceipts![1]!.managed).toMatchObject({ ordinal: 2, rerun });
      const conflict = await current.call('request', {
        checkId: 'gate',
        rerun: { ...rerun, reason: 'A different replay is not the same admission' },
      });
      expect(conflict.isError).toBe(true);
      expect(state.verificationReceipts).toHaveLength(2);
      expect(fixture.starts).toBe(2);
      expect(await readStream(current, first.receiptId, 'stderr')).toBe(fixture.stderr);
      writeFileSync(
        join(inputOptions(h, state, group).worktree, 'lib.ts'),
        'export const value = 2;\n',
      );
      expect(await status(second.receiptId)).toMatchObject({
        status: 'passed',
        freshness: { status: 'stale' },
      });
      const report = (receiptId: string) =>
        h.call('report', {
          token,
          verdict: 'done',
          summary: 'Checked the final edit',
          feedback: null,
          questions: null,
          implementation: { files: ['lib.ts'], resolutions: [], checks: [{ receiptId }] },
        });
      await expect(report(second.receiptId)).rejects.toThrow(/stale|unknown|fresh/);
      expect(attempt.report).toBeNull();
      const third = await request();
      expect(third.receiptId).not.toBe(second.receiptId);
      await fixture.finish(2, 0);
      expect(await terminal(third.receiptId)).toMatchObject({
        status: 'passed',
        freshness: { status: 'fresh' },
      });
      await report(third.receiptId);
      expect(attempt.report?.implementation?.checks).toEqual([{ receiptId: third.receiptId }]);
      expect(fixture.starts).toBe(3);
      expect(state.verificationReceipts).toHaveLength(3);
    } finally {
      await client?.close();
      await h.close();
    }
  }, 30_000);

  it('retains observed exit history but rejects a check whose inputs changed during execution', async () => {
    const fixture = await executionFixture();
    const { h } = fixture;
    let client: Worker | undefined;
    try {
      const { state, group, attempt, token } = await heldImplementation(h);
      client = await worker(h, token);
      const { receiptId } = value<WorkerCheckResult>(
        await client.call('request', { checkId: 'gate' }),
      );
      await until('running managed executor', () => fixture.starts === 1);
      writeFileSync(
        join(inputOptions(h, state, group).worktree, 'lib.ts'),
        'changed during check\n',
      );
      await fixture.finish(0, 0);
      await until('check completion', () => Boolean(state.verificationReceipts?.[0]?.completion));
      const status = value<WorkerCheckStatus>(await client.call('status', { receiptId }));
      expect(status.exitCode).toBe(0);
      expect(status.freshness.status).not.toBe('fresh');
      expect(status.status).not.toBe('passed');
      await expect(
        h.call('report', {
          token,
          verdict: 'done',
          summary: 'Cannot claim fresh success',
          feedback: null,
          questions: null,
          implementation: { files: ['lib.ts'], resolutions: [], checks: [{ receiptId }] },
        }),
      ).rejects.toThrow(/stale|unknown|fresh|passed/);
      expect(attempt.report).toBeNull();
      expect(await readStream(client, receiptId, 'stdout')).toBe(fixture.stdout);
      expect(fixture.starts).toBe(1);
    } finally {
      await client?.close();
      await h.close();
    }
  }, 30_000);

  it('rejects execution controls and malformed ranges with otherwise valid execution and output', async () => {
    const fixture = await executionFixture();
    const { h } = fixture;
    let client: Worker | undefined;
    try {
      const { state, token } = await heldImplementation(h);
      client = await worker(h, token);
      const { receiptId } = value<WorkerCheckResult>(
        await client.call('request', { checkId: 'gate' }),
      );
      await fixture.finish(0, 1);
      await until('saved baseline output', () =>
        Boolean(state.verificationReceipts?.[0]?.completion),
      );
      expect(
        value<Page>(
          await client.call('read_output', {
            receiptId,
            stream: 'stdout',
            offset: 0,
            limit: 7,
          }),
        ).base64,
      ).not.toBe('');
      for (const control of [
        { argv: ['sh', '-c', 'exit 0'] },
        { cwd: '/outside' },
        { env: { SECRET: 'injected' } },
        { token: 'foreign' },
        { scope: 'final' },
        { status: 'passed' },
      ]) {
        const result = await client.call('request', { checkId: 'gate', ...control });
        expect(result.isError, JSON.stringify(control)).toBe(true);
      }
      for (const range of [
        { offset: -1, limit: 7 },
        { offset: 0.5, limit: 7 },
        { offset: 0, limit: 0 },
        { offset: 0, limit: 65537 },
      ]) {
        const result = await client.call('read_output', {
          receiptId,
          stream: 'stdout',
          ...range,
        });
        expect(result.isError).toBe(true);
      }
      expect(state.verificationReceipts).toHaveLength(1);
      expect(fixture.starts).toBe(1);
    } finally {
      await client?.close();
      await h.close();
    }
  }, 30_000);

  it('pages both saved streams idempotently and reauthorizes every read', async () => {
    const h = await harness(managedConfig);
    let client: Worker | undefined;
    let stranger: Worker | undefined;
    let foreign: Worker | undefined;
    try {
      const { state, group, attempt, token, tokens } = await heldImplementation(h, 2);
      client = await worker(h, token);
      stranger = await worker(h, 'unknown-token');
      const options = inputOptions(h, state, group);
      const { verification } = h.running.application.services.runs;
      const begun = await verification.begin(
        {
          runId: state.run.id,
          groupId: group.slug,
          attemptSeq: attempt.seq,
          generation: attempt.generation,
          checkId: 'gate',
          invocationId: 'managed-read-fixture',
          eventId: 'managed-read-start',
        },
        options,
        { secrets: [], redactionSafe: true },
      );
      const stdout = 'stdout: café\nsecond line\n';
      const stderr = 'stderr: failure detail\nlast line\n';
      const logs = h.running.application.services.verificationLogs;
      await logs.append(begun.logRef, 'stdout', Buffer.from(stdout));
      await logs.append(begun.logRef, 'stderr', Buffer.from(stderr));
      await verification.finish(
        state.run.id,
        begun.id,
        {
          eventId: 'managed-read-exit',
          endedAt: Date.now(),
          exitCode: 1,
          signal: null,
          timedOut: false,
          cancelled: false,
        },
        options,
      );
      const receiptBeforeRead = structuredClone(state.verificationReceipts);
      const status = value<{ status: string; outputAvailable: boolean }>(
        await client.call('status', { receiptId: begun.id }),
      );
      expect(status).toMatchObject({ status: 'failed', outputAvailable: true });
      expect(await readStream(client, begun.id, 'stdout')).toBe(stdout);
      expect(await readStream(client, begun.id, 'stderr')).toBe(stderr);
      expect(tokens[1]).not.toBe(token);
      foreign = await worker(h, tokens[1]!);
      for (const [operation, args] of [
        ['status', { receiptId: begun.id }],
        ['read_output', { receiptId: begun.id, stream: 'stdout', offset: 0, limit: 7 }],
      ] as const) {
        const denied = await foreign.call(operation, args);
        expect(denied.isError).toBe(true);
        expect(text(denied)).toMatch(/foreign|unknown|authoriz/i);
        expect(text(denied)).not.toContain('café');
      }
      for (const [operation, args] of [
        ['request', { checkId: 'gate' }],
        ['status', { receiptId: begun.id }],
        ['read_output', { receiptId: begun.id, stream: 'stdout', offset: 0, limit: 7 }],
      ] as const) {
        const denied = await stranger.call(operation, args);
        expect(denied.isError).toBe(true);
        expect(text(denied)).toMatch(/token|authoriz|expired/i);
        expect(text(denied)).not.toContain('café');
      }
      expect(state.verificationReceipts).toEqual(receiptBeforeRead);
      await h.call('cancel', { runId: state.run.id });
      for (const [operation, args] of [
        ['request', { checkId: 'gate' }],
        ['status', { receiptId: begun.id }],
        ['read_output', { receiptId: begun.id, stream: 'stderr', offset: 0, limit: 7 }],
      ] as const) {
        const revoked = await client.call(operation, args);
        expect(revoked.isError).toBe(true);
      }
      expect(state.verificationReceipts).toEqual(receiptBeforeRead);
    } finally {
      await foreign?.close();
      await stranger?.close();
      await client?.close();
      await h.close();
    }
  }, 30_000);
});
