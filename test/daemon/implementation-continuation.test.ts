import { appendFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { controlledLaunch } from './implementation-supervisor.ts';
import { git, settle, until } from './harness.ts';
import { singleUnitScope } from '../../src/feature/runs/types/index.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation, progressConfig, value, worker } from './managed-checks-helpers.ts';
import { closeChain } from './unit-plan-chain.helpers.ts';
import { writeConfigDirectory } from '../fixtures/config.ts';
import {
  codeCalls,
  continuationConfig,
  continuationFixture,
  expire,
  policy,
  retained,
  writerFor,
} from './implementation-continuation-helpers.ts';

const preparation = vi.hoisted(() => ({
  gate: null as Promise<void> | null,
  entered: false,
  completed: false,
}));
vi.mock('../../src/feature/runs/services/effects/skills/index.ts', async (original) => {
  const native =
    await original<typeof import('../../src/feature/runs/services/effects/skills/index.ts')>();
  return {
    ...native,
    async startWithSkills(...args: Parameters<typeof native.startWithSkills>) {
      const gate = preparation.gate;
      if (!gate || args[3].slug !== 'coder') return native.startWithSkills(...args);
      const [dependencies, state, key, , , , directory, begin, fail] = args;
      // loadCheckpoint is inside engine.serial, so blocking it would deadlock
      // Cancel. Exercise the actual outside-queue preparer and its waitingToSpawn
      // fence instead, with only its registry network port replaced by a gate.
      void native
        .startWithRegistrySkills(
          {
            ...dependencies,
            registrySkills: {
              ...dependencies.registrySkills,
              async pin() {
                preparation.entered = true;
                await gate;
                return { pinned: [], problems: [] };
              },
            },
          },
          state,
          key,
          { kind: 'registry', wanted: [], missing: ['registry:acceptance-preparation'] },
          directory,
          begin,
          fail,
        )
        .finally(() => {
          preparation.completed = true;
        });
    },
  };
});

vi.mock('../../src/feature/agents/services/supervisor.ts', async (original) => {
  const native = await original<typeof import('../../src/feature/agents/services/supervisor.ts')>();
  return {
    ...native,
    launchProcess: (...args: Parameters<typeof native.launchProcess>) =>
      controlledLaunch(native.launchProcess, ...args),
  };
});

async function measureContinuation(history: 'short' | 'long' | 'lost') {
  let now = 1_000_000;
  const f = await executionFixture(progressConfig, null, {
    now: () => now,
    environment: { AIP_FAKE_CONTROLLED_TREE: '1', AIP_FAKE_FIRST_SESSION_ID: 'session-1' },
  });
  const { h } = f;
  let client: Awaited<ReturnType<typeof worker>> | undefined;
  try {
    const { state, group, attempt, token } = await heldImplementation(h, 1, true, 'observe');
    const runId = state.run.id;
    const call = codeCalls(h)[0]!;
    await until('original session saved', () => attempt.sessionId === call.sessionId);
    for (const [name, text] of Object.entries(retained)) writeFileSync(join(call.cwd, name), text);
    const marker = 'Irrelevant transcript marker Ω';
    const historicalText = marker.repeat(history === 'short' ? 1 : 1000);
    appendFileSync(
      call.historyFile,
      `${JSON.stringify({ role: 'assistant', content: historicalText })}\n`,
    );
    const db = new DatabaseSync(join(call.home, 'opencode.db'));
    try {
      db.prepare('INSERT INTO message VALUES (?, ?, ?)').run(
        'old-msg',
        call.sessionId,
        '{"role":"assistant"}',
      );
      db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)').run(
        'old-part',
        'old-msg',
        call.sessionId,
        JSON.stringify({ type: 'text', text: historicalText }),
      );
    } finally {
      db.close();
    }
    client = await worker(h, token);
    const scope = singleUnitScope(state, group, attempt)!;
    const { receiptId } = value<{ receiptId: string }>(
      await client.call('request', {
        checkId: 'gate',
        singleUnit: scope,
      }),
    );
    await f.finish(0, 1);
    await until('failed receipt sealed', () => f.releases === 1);
    const readOutput = { receiptId, stream: 'stdout', offset: 0, limit: 65_536 };
    const original = value(await client.call('read_output', readOutput));
    const receipts = structuredClone(state.verificationReceipts);
    const writer = writerFor(h, 0);
    if (history === 'lost') unlinkSync(join(call.home, 'opencode.db'));
    now += 2000;
    await expire(h, runId, attempt.seq);
    await until('timeout revokes writer', () => writer.stopped);
    writer.allowExit();
    await until(
      'CLI exit leaves the tree barrier',
      () => !!group.singleUnit?.admissions[0]?.pendingExit,
    );
    expect(codeCalls(h)).toHaveLength(1);
    expect((await client.call('read_output', readOutput)).isError).toBe(true);
    await expect(
      h.call('report', {
        token,
        singleUnit: scope,
        verdict: 'done',
        summary: 'Retired attempt',
      }),
    ).rejects.toThrow();
    await writer.proveExit();
    await until('one new writer after tree exit', () => codeCalls(h).length === 2);
    const resumed = codeCalls(h)[1]!;
    expect(resumed).toMatchObject({
      cwd: call.cwd,
      resume: history === 'lost' ? null : call.sessionId,
    });
    expect(resumed.workerToken).not.toBe(token);
    if (history === 'lost') expect(resumed.home).not.toBe(call.home);
    else expect(resumed.home).toBe(call.home);
    const payload = `${resumed.prompt}\n${resumed.message}`;
    const encoded = payload
      .split('\n')
      .find((line) => line.startsWith('{"version":1,"provenance":'));
    expect(encoded).toBeDefined();
    expect(JSON.parse(encoded!)).toMatchObject({
      provenance: { mode: history === 'lost' ? 'full' : 'delta' },
      facts: { checks: [{ receiptId, outcome: 'failed' }] },
    });
    if (history === 'lost') expect(payload).toContain(group.task);
    expect(payload).not.toContain(marker);
    expect(payload).not.toContain(token);
    expect(state.verificationReceipts).toEqual(receipts);
    expect(f.starts).toBe(1);
    expect(group.singleUnit?.continuation?.continuations).toBe(1);
    for (const [name, text] of Object.entries(retained))
      expect(readFileSync(join(resumed.cwd, name), 'utf8')).toBe(text);
    const currentClient = await worker(h, resumed.workerToken);
    try {
      expect(value(await currentClient.call('read_output', readOutput))).toEqual(original);
    } finally {
      await currentClient.close();
    }
    return {
      historyBytes: Buffer.byteLength(historicalText),
      sentBytes: Buffer.byteLength(resumed.prompt) + Buffer.byteLength(resumed.message),
      initialBytes: Buffer.byteLength(call.prompt) + Buffer.byteLength(call.message),
    };
  } finally {
    try {
      await client?.close();
    } finally {
      await closeChain(h);
    }
  }
}

describe('implementation continuation through IPC and controlled fake-runtime tree proof', () => {
  it('P10-R03: unchanged recovery sends no additional bytes when unrelated history grows', async () => {
    const short = await measureContinuation('short');
    const long = await measureContinuation('long');
    const lost = await measureContinuation('lost');
    expect(long.historyBytes).toBe(short.historyBytes * 1000);
    expect(long.sentBytes).toBe(short.sentBytes);
    expect(lost.initialBytes).toBeGreaterThan(0);
    expect(lost.sentBytes).toBeGreaterThan(0);
    console.info('P10 fake dispatch UTF-8 bytes (prompt + message)', { short, long, lost });
  }, 45_000);

  it('retains dirty bytes, fences CLI exit, resumes exactly once, and persists the exhausted wallet', async () => {
    const f = await continuationFixture();
    const { h } = f;
    try {
      const { state, group, attempt, scope, runId } = await f.start();
      expect(state.run.implementationContinuation).toEqual(policy);
      expect(codeCalls(h)[0]!.sessionId).toBe('session-1');
      const first = codeCalls(h)[0]!;
      const head = git(first.cwd, 'rev-parse', 'HEAD');
      const refs = git(
        h.repo,
        'for-each-ref',
        '--format=%(refname):%(objectname)',
        `refs/aip/${runId}`,
      );
      f.advance(2000);
      // Use the real deadline timer in this positive acceptance case.
      await until('timeout revokes lease before physical exit', () => writerFor(h, 0).stopped);
      expect(group.singleUnit!.admissions[0]!.revoked).toBe(true);
      expect(writerFor(h, 0).cliExited).toBe(false);
      expect(codeCalls(h)).toHaveLength(1);
      const late = () =>
        h.call('report', {
          token: first.workerToken,
          singleUnit: scope,
          verdict: 'done',
          summary: 'late report',
          feedback: null,
          questions: null,
        });
      await expect(late()).rejects.toThrow();
      writerFor(h, 0).allowExit();
      await until(
        'CLI exit is accounted but not accepted as tree proof',
        () => !!group.singleUnit!.admissions[0]!.pendingExit,
      );
      const spent = group.singleUnit!.spentMs;
      expect(spent).toBe(2000);
      f.advance(5000);
      await settle(h);
      expect(group.singleUnit!.spentMs).toBe(spent);
      expect(group.singleUnit!.admissions[0]!.exited).toBe(false);
      expect(codeCalls(h)).toHaveLength(1);
      expect(git(first.cwd, 'rev-parse', 'HEAD')).toBe(head);
      expect(
        git(h.repo, 'for-each-ref', '--format=%(refname):%(objectname)', `refs/aip/${runId}`),
      ).toBe(refs);
      for (const [path, bytes] of Object.entries(retained)) {
        expect(readFileSync(join(first.cwd, path), 'utf8')).toBe(bytes);
      }
      expect(readFileSync(join(h.repo, 'lib.ts'), 'utf8')).toBe('export const value = 1;\n');
      await writerFor(h, 0).proveExit();
      await until('second authorized writer', () => codeCalls(h).length === 2);
      const second = codeCalls(h)[1]!;
      expect(second.workerToken).not.toBe(first.workerToken);
      expect(second.resume).toBe('session-1');
      expect(second.sessionId).toBe('session-1');
      expect(second.home).toBe(first.home);
      expect(second.cwd).toBe(first.cwd);
      expect(group.attempts.at(-1)!.input.continuationEnvelope?.provenance.mode).toBe('delta');
      await expect(late()).rejects.toThrow();
      await expire(h, runId, attempt.seq); // Duplicate retired timeout is harmless.
      const runs = h.running.application.services.runs;
      await runs.engine.serial(async () => {
        await runs.engine.apply(state, { kind: 'unit_elapsed', scope, elapsedMs: 2000 });
        await runs.engine.apply(state, { kind: 'unit_writer_exited', scope, elapsedMs: 2000 });
      });
      expect(group.singleUnit!.spentMs).toBe(spent);
      expect(codeCalls(h)).toHaveLength(2);
      f.advance(1500);
      await expire(h, runId, group.attempts.at(-1)!.seq);
      await writerFor(h, 1).proveExit();
      await until(
        'human-only continuation limit',
        () => group.singleUnit!.continuation?.stopReason === 'max_continuations',
      );
      expect(group.singleUnit!.admissions).toHaveLength(2);
      const savedSpent = group.singleUnit!.spentMs;
      const admissions = structuredClone(group.singleUnit!.admissions);
      for (let restart = 0; restart < 2; restart += 1) {
        await h.restart();
        await settle(h);
        const reopened = h.running.application.services.runs.states.get(runId).groups[0]!;
        expect(reopened.singleUnit!.spentMs).toBe(savedSpent);
        expect(reopened.singleUnit!.admissions).toEqual(admissions);
        expect(reopened.singleUnit!.continuation?.stopReason).toBe('max_continuations');
        expect(codeCalls(h)).toHaveLength(2);
      }
    } finally {
      await f.close();
    }
  }, 30_000);

  it.each([
    ['unit wall', { unitWallMs: 2500 }, 2000, 'unit_wall'],
    ['step agent', { stepAgentMs: 2500 }, 2000, 'step_agent'],
    ['known tokens', { unitTokens: 120 }, 1000, 'unit_tokens'],
  ] as const)(
    'does not spawn a second writer after %s exhaustion',
    async (_label, patch, elapsed, reason) => {
      const f = await continuationFixture(patch);
      try {
        const { group, attempt, runId } = await f.start();
        f.advance(elapsed);
        await expire(f.h, runId, attempt.seq);
        await writerFor(f.h, 0).proveExit();
        await until(reason, () => group.singleUnit!.continuation?.stopReason === reason);
        await settle(f.h);
        expect(codeCalls(f.h)).toHaveLength(1);
        expect(group.singleUnit!.spentMs).toBe(elapsed);
      } finally {
        await f.close();
      }
    },
    30_000,
  );

  it.each(['missing', 'truncated'] as const)(
    'uses full P.3 in a new home when history is %s',
    async (loss) => {
      const f = await continuationFixture({ automatic: false });
      try {
        const { group, attempt, runId } = await f.start();
        f.advance(1000);
        await expire(f.h, runId, attempt.seq);
        await writerFor(f.h, 0).proveExit();
        await until(
          'manual continuation ready',
          () => group.singleUnit!.continuation?.reason === 'ready_to_continue',
        );
        const first = codeCalls(f.h)[0]!;
        if (loss === 'missing') unlinkSync(join(first.home, 'opencode.db'));
        else {
          const db = new DatabaseSync(join(first.home, 'opencode.db'));
          try {
            db.prepare('DELETE FROM part WHERE session_id = ?').run(first.sessionId);
          } finally {
            db.close();
          }
        }
        await f.h.call('retry', {
          runId,
          group: group.slug,
          continueImplementation: true,
          attemptSeq: attempt.seq,
        });
        await until('full replacement', () => codeCalls(f.h).length === 2);
        const second = codeCalls(f.h)[1]!;
        expect(second.resume).toBeNull();
        expect(second.home).not.toBe(first.home);
        expect(second.sessionId).not.toBe(first.sessionId);
        expect(group.attempts.at(-1)!.input.continuationEnvelope?.provenance.mode).toBe('full');
        expect(group.singleUnit!.spentMs).toBe(1000);
        expect(group.singleUnit!.continuation?.continuations).toBe(1);
      } finally {
        await f.close();
      }
    },
    30_000,
  );

  it('does not infer automatic continuation from singleUnit and P.3', async () => {
    const f = await continuationFixture();
    try {
      const { state, group, attempt, runId } = await f.start(false);
      expect(state.run.implementationContinuation).toBeNull();
      await expire(f.h, runId, attempt.seq);
      await writerFor(f.h, 0).proveExit();
      await settle(f.h);
      expect(codeCalls(f.h)).toHaveLength(1);
      expect(group.singleUnit!.continuation).toBeUndefined();
    } finally {
      await f.close();
    }
  }, 30_000);

  it('distinguishes unknown token telemetry from known token exhaustion', async () => {
    const f = await continuationFixture();
    try {
      f.h.script({ plan: [{}], code: [{ waitFor: f.h.gate('never'), noReport: true }] });
      const { group, attempt, runId } = await f.start();
      f.advance(1000);
      await expire(f.h, runId, attempt.seq);
      await writerFor(f.h, 0).proveExit();
      await until(
        'unknown usage stop',
        () => group.singleUnit!.continuation?.stopReason === 'tokens_unknown',
      );
      expect(codeCalls(f.h)).toHaveLength(1);
      expect(attempt.usage).toBeNull();
    } finally {
      await f.close();
    }
  }, 30_000);

  it('holds an unknown owner across two daemon restarts without assuming no PID means exit', async () => {
    const f = await continuationFixture();
    try {
      const { runId, attempt, group } = await f.start();
      f.advance(1000);
      await expire(f.h, runId, attempt.seq);
      writerFor(f.h, 0).allowExit();
      await until(
        'unproven CLI outcome persisted',
        () => !!group.singleUnit!.admissions[0]!.pendingExit,
      );
      for (let restart = 0; restart < 2; restart += 1) {
        await f.h.restart();
        await settle(f.h);
        const reopened = f.h.running.application.services.runs.states.get(runId).groups[0]!;
        expect(reopened.singleUnit!.admissions[0]!.exited).toBe(false);
        expect(reopened.singleUnit!.spentMs).toBe(1000);
        expect(codeCalls(f.h)).toHaveLength(1);
      }
    } finally {
      await f.close();
    }
  }, 30_000);

  it('rechecks model compatibility after refresh and uses full input without refilling the wallet', async () => {
    const f = await continuationFixture({ automatic: false });
    try {
      const { group, attempt, runId } = await f.start();
      f.advance(1000);
      await expire(f.h, runId, attempt.seq);
      await writerFor(f.h, 0).proveExit();
      await until(
        'manual continuation ready',
        () => group.singleUnit!.continuation?.reason === 'ready_to_continue',
      );
      writeConfigDirectory(
        f.h.repo,
        continuationConfig.replace('model: anthropic/sonnet', 'model: anthropic/opus'),
      );
      await f.h.call('retry', {
        runId,
        group: group.slug,
        refreshConfig: true,
        continueImplementation: true,
        attemptSeq: attempt.seq,
      });
      await until('new-model writer', () => codeCalls(f.h).length === 2);
      expect(codeCalls(f.h)[1]!.resume).toBeNull();
      expect(codeCalls(f.h)[1]!.home).not.toBe(codeCalls(f.h)[0]!.home);
      expect(group.attempts.at(-1)!.model).toBe('anthropic/opus');
      expect(group.attempts.at(-1)!.input.continuationEnvelope?.provenance.mode).toBe('full');
      expect(group.singleUnit!.spentMs).toBe(1000);
      expect(group.singleUnit!.continuation?.continuations).toBe(1);
    } finally {
      await f.close();
    }
  }, 30_000);

  it('cancels a replacement during preparation without creating another physical writer', async () => {
    const f = await continuationFixture();
    let release!: () => void;
    try {
      const { group, attempt, runId } = await f.start();
      preparation.entered = false;
      preparation.completed = false;
      preparation.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      f.advance(1000);
      await expire(f.h, runId, attempt.seq);
      await writerFor(f.h, 0).proveExit();
      await until('replacement preparation held', () => preparation.entered);
      await f.h.call('cancel', { runId, group: group.slug });
      expect(preparation.completed).toBe(false);
      expect(group.status).toBe('cancelled');
      release();
      preparation.gate = null;
      await until(
        'cancelled preparation retires through the no-spawn fence',
        () => preparation.completed,
      );
      await settle(f.h);
      expect(codeCalls(f.h)).toHaveLength(1);
      expect(group.singleUnit!.continuation?.intentSeq).toBeUndefined();
      expect(group.singleUnit!.admissions.at(-1)).toMatchObject({
        spawned: false,
        revoked: true,
        exited: true,
      });
      await f.h.restart();
      await settle(f.h);
      expect(codeCalls(f.h)).toHaveLength(1);
    } finally {
      release?.();
      preparation.gate = null;
      await f.close();
    }
  }, 30_000);
});
