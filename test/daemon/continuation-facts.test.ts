import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ContinuationFacts } from '../../src/feature/agents/types/index.ts';
import { readContinuationFacts } from '../../src/feature/runs/services/index.ts';
import { workerHistoryRecords } from '../../src/feature/runs/types/history/worker-page.ts';
import { worktreePath } from '../../src/feature/runs/services/effects/worktrees.ts';
import type { VerificationLogsPort } from '../../src/feature/runs/ports/index.ts';
import type { RunState, Group, Attempt } from '../../src/feature/runs/types/index.ts';
import { executionFixture } from './managed-checks-execution.ts';
import {
  heldImplementation,
  managedConfig,
  worker,
  value,
  type Worker,
} from './managed-checks-helpers.ts';
import { git, until, type Harness } from './harness.ts';

const config = managedConfig.replace(
  '    feature:\n',
  '    feature:\n      continuation_envelope: { version: 1 }\n',
);

function calls(
  h: Harness,
): { step: string; message: string; prompt: string; workerToken: string }[] {
  const path = join(h.fakeState, 'calls.jsonl');
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : [];
}

function envelope(h: Harness) {
  const call = calls(h)
    .filter((one) => one.step === 'code')
    .at(-1)!;
  const text = `${call.prompt}\n${call.message}`;
  const line = text.split('\n').find((line) => line.startsWith('{"version":1,"provenance":'));
  if (!line) throw new Error('fake launch did not receive the continuation envelope');
  return JSON.parse(line) as {
    facts: ContinuationFacts;
    records: unknown[];
    provenance: { mode: string };
  };
}

async function timeout(h: Harness, state: RunState, group: Group, attempt: Attempt) {
  const { engine } = h.running.application.services.runs;
  await engine.serial(() =>
    engine.apply(state, { kind: 'timed_out', group: group.slug, seq: attempt.seq }),
  );
  await until(
    'physical fake-agent timeout cleanup',
    () =>
      !attempt.awaitingExit &&
      !h.running.application.services.runs.effects
        .agentRoots()
        .some((root) => root.run === state.run.id),
  );
}

describe('continuation facts from canonical receipts and the physical tree', () => {
  it('keeps the latest outcome separate from freshness, exact saved diagnostics and output loss', async () => {
    const fixture = await executionFixture();
    const { h } = fixture;
    let client: Worker | undefined;
    try {
      const { state, group, attempt, token } = await heldImplementation(h);
      client = await worker(h, token);
      const first = value<{ receiptId: string }>(await client.call('request', { checkId: 'gate' }));
      await fixture.finish(0, 0);
      await until('durable successful receipt', () =>
        Boolean(state.verificationReceipts?.[0]?.completion),
      );
      const logs = h.running.application.services.verificationLogs;
      // The fake is gated and never writes during this explicit trusted fixture lease.
      const deps = { inputs: fixture.inputs, logs, physicallyReady: () => true };
      const tree = worktreePath(state, group);
      const read = () => readContinuationFacts(deps, state, group, attempt, tree);
      const fresh = await read();
      expect(fresh.checks[0]).toMatchObject({
        receiptId: first.receiptId,
        outcome: 'passed',
        freshness: { status: 'fresh' },
      });
      const original = readFileSync(join(tree, 'lib.ts'), 'utf8');
      writeFileSync(join(tree, 'lib.ts'), 'index-only edit\n');
      git(tree, 'add', '--', 'lib.ts');
      writeFileSync(join(tree, 'lib.ts'), original);
      const staged = await read();
      expect(staged.tree.changedPaths).toEqual(['lib.ts']);
      expect(staged.tree.digest).not.toBe(fresh.tree.digest);
      expect(staged.checks[0]!.freshness.status).toBe('stale');
      writeFileSync(join(tree, 'lib.ts'), 'edited after successful check\n');
      writeFileSync(join(tree, 'new.ts'), 'untracked\n');
      const edited = await read();
      expect(edited.tree.changedPaths).toEqual(['lib.ts', 'new.ts']);
      expect(edited.tree.digest).not.toBe(fresh.tree.digest);
      expect(edited.checks[0]).toMatchObject({ outcome: 'passed', freshness: { status: 'stale' } });
      unlinkSync(join(tree, 'lib.ts'));
      const deleted = await read();
      expect(deleted.tree.changedPaths).toContain('lib.ts');
      expect(deleted.tree.digest).not.toBe(edited.tree.digest);
      const second = value<{ receiptId: string }>(
        await client.call('request', { checkId: 'gate' }),
      );
      await fixture.finish(1, 1);
      await until('durable failed receipt', () =>
        Boolean(state.verificationReceipts?.[1]?.completion),
      );
      const failed = await read();
      expect(failed.checks).toHaveLength(1);
      expect(failed.checks[0]).toMatchObject({
        receiptId: second.receiptId,
        outcome: 'failed',
        exitCode: 1,
        outputAvailable: true,
      });
      expect(failed.checks[0]!.summary).toBe(
        `stdout:\n${fixture.stdout}\nstderr:\n${fixture.stderr}`,
      );
      expect(failed.checks[0]!.logs).toEqual([
        {
          logRef: state.verificationReceipts![1]!.logRef,
          stream: 'stdout',
          offset: 0,
          endOffset: Buffer.byteLength(fixture.stdout),
        },
        {
          logRef: state.verificationReceipts![1]!.logRef,
          stream: 'stderr',
          offset: 0,
          endOffset: Buffer.byteLength(fixture.stderr),
        },
      ]);
      const missing: VerificationLogsPort = new Proxy(logs, {
        get(target, key) {
          if (key === 'metadata')
            return async () => {
              throw new Error('private path must not leak');
            };
          const value = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const lost = await readContinuationFacts(
        { ...deps, logs: missing },
        state,
        group,
        attempt,
        tree,
      );
      expect(lost.checks[0]).toMatchObject({
        outcome: 'failed',
        freshness: { status: 'unknown' },
        outputAvailable: false,
        summary: '',
        losses: ['integrity-unavailable'],
        logs: [],
      });
      expect(fixture.starts).toBe(2);
      expect(state.verificationReceipts).toHaveLength(2);
      const blocked = await readContinuationFacts(
        { ...deps, physicallyReady: () => false },
        state,
        group,
        attempt,
        tree,
      );
      expect(blocked.tree).toMatchObject({
        digest: null,
        complete: false,
        reasons: ['physical-barrier-unavailable'],
      });
      expect(blocked.checks[0]!.freshness.status).toBe('unknown');
    } finally {
      await client?.close();
      await h.close();
    }
  }, 30_000);

  it('launches after timeout and recovery with the last fake edit, no checkpoint and no manufactured check', async () => {
    const fixture = await executionFixture(config);
    const { h } = fixture;
    let client: Worker | undefined;
    try {
      const { state, group, attempt, token } = await heldImplementation(h);
      client = await worker(h, token);
      const first = value<{ receiptId: string }>(await client.call('request', { checkId: 'gate' }));
      await fixture.finish(0, 0);
      await until(
        'receipt before any handoff',
        () => state.verificationReceipts?.[0]?.status === 'passed',
      );
      expect(attempt.report).toBeNull();
      const originalMode = attempt.input.continuationEnvelope?.provenance.mode;
      await timeout(h, state, group, attempt);
      h.script({
        code: [
          {},
          {
            write: { 'lib.ts': 'last fake edit\n', 'untracked.ts': 'new input\n' },
            hang: true,
            noReport: true,
          },
          { waitFor: h.gate('final'), noReport: true },
        ],
      });
      await h.call('retry', { runId: state.run.id, group: group.slug });
      await until(
        'fake final edit',
        () =>
          readFileSync(join(worktreePath(state, group), 'lib.ts'), 'utf8') === 'last fake edit\n',
      );
      const second = group.attempts.at(-1)!;
      const beforeEditDigest = envelope(h).facts.tree.digest;
      await timeout(h, state, group, second);
      await h.restart();
      const reopened = h.running.application.services.runs.states.get(state.run.id);
      const recoveredGroup = reopened.groups[0]!;
      expect(reopened.verificationReceipts).toHaveLength(1);
      expect(recoveredGroup.attempts.find((one) => one.seq === attempt.seq)?.report).toBeNull();
      await h.call('retry', { runId: state.run.id, group: group.slug });
      await until(
        'third physical fake launch',
        () => calls(h).filter((one) => one.step === 'code').length === 3,
      );
      const projected = envelope(h);
      expect(projected.facts.tree.reasons).toEqual([]);
      expect(projected.facts.tree.changedPaths).toEqual(['lib.ts', 'untracked.ts']);
      expect(projected.facts.tree.digest).not.toBe(beforeEditDigest);
      expect(projected.facts.checks[0]).toMatchObject({
        receiptId: first.receiptId,
        outcome: 'passed',
        freshness: { status: 'stale' },
      });
      const current = recoveredGroup.attempts.at(-1)!;
      expect(current.input.continuationEnvelope?.provenance.mode).toBe(originalMode);
      expect(current.input.checkpoint).toBeUndefined();
      expect(current.input.continuationEnvelope?.facts).toBeUndefined();
      expect(fixture.starts).toBe(1);
      expect(reopened.verificationReceipts).toHaveLength(1);
      expect(existsSync(join(worktreePath(reopened, recoveredGroup), 'checkpoint.md'))).toBe(false);
      // Overflow reload uses the existing paginated history and read-only check tools.
      const records = workerHistoryRecords(reopened, recoveredGroup.slug);
      const receiptRecords = records.filter((record) => record.kind === 'receipt');
      expect(receiptRecords).toHaveLength(1);
      expect(JSON.parse(receiptRecords[0]!.text)).toMatchObject({
        receiptId: first.receiptId,
        outcome: 'passed',
      });
      expect(receiptRecords[0]!.text).not.toContain(worktreePath(reopened, recoveredGroup));
      await client.close();
      client = await worker(
        h,
        calls(h)
          .filter((one) => one.step === 'code')
          .at(-1)!.workerToken,
      );
      const prior = value<{ status: string; freshness: { status: string } }>(
        await client.call('status', { receiptId: first.receiptId }),
      );
      expect(prior.status).toBe('passed');
      expect(prior.freshness.status).not.toBe('fresh');
      const output = value<{ eof: boolean }>(
        await client.call('read_output', {
          receiptId: first.receiptId,
          stream: 'stderr',
          offset: 0,
          limit: 65536,
        }),
      );
      expect(output.eof).toBe(true);
      expect(fixture.starts).toBe(1);
    } finally {
      await client?.close();
      await h.close();
    }
  }, 30_000);
});
