import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  conversationFolder,
  purgeConversations,
} from '../../../src/feature/runs/services/effects/conversations.ts';
import { finishAttempt } from '../../../src/feature/runs/services/effects/conversations/outcome.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { group, run, runningAttempt, step } from './helpers.ts';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'aip-exit-cleanup-'));
  roots.push(root);
  const state = run(1, {
    configText: `swarm:
  specialists:
    coder: { name: Coder, runtime: codex }
  pipelines:
    feature:
      steps: [{ id: code, specialist: coder }]
`,
  });
  state.run.repository = root;
  step(state);
  const attempt = runningAttempt(state);
  const g = group(state);
  const folder = conversationFolder(state, g.slug, attempt)!;
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'history'), 'still used by child');
  return { state, g, attempt, folder };
}

describe('physical-exit conversation cleanup barrier', () => {
  it.each(['cancel', 'timed_out', 'step_skip'] as const)(
    'cleans a legacy %s exit and records only telemetry after replacement',
    async (kind) => {
      const state = run(1);
      step(state);
      const g = group(state);
      const retired = runningAttempt(state);
      expect(retired.input.review).toBeUndefined();
      if (kind === 'step_skip') transition(state, { kind, step: retired.stepId, skip: true }, 2000);
      else transition(state, { kind, group: g.slug, seq: retired.seq }, 2000);
      expect(retired.awaitingExit).toBeUndefined();
      if (kind !== 'step_skip') transition(state, { kind: 'retry', group: g.slug }, 2100);
      step(state, 2200);
      const replacement = runningAttempt(state);
      expect(replacement.seq).not.toBe(retired.seq);
      const before = structuredClone(state);
      const apply = vi.fn(async (_state, event) => {
        expect(transition(state, event, 3000)).toEqual([]);
      });
      const dependencies = { context: { apply } } as unknown as Parameters<typeof finishAttempt>[0];
      const parts = {
        outside: { forget: vi.fn(), finish: vi.fn().mockResolvedValue(null) },
        actions: { discardChanges: vi.fn() },
      } as unknown as Parameters<typeof finishAttempt>[1];
      const key = { run: state.run.id, group: g.slug, seq: retired.seq };
      const usage = { inputTokens: 42, outputTokens: 7 };
      expect(() =>
        transition(
          state,
          {
            kind: 'report',
            group: g.slug,
            seq: retired.seq,
            report: { verdict: 'done', summary: 'Too late', feedback: null },
          },
          2900,
        ),
      ).toThrow(/not running/);
      await finishAttempt(
        dependencies,
        parts,
        state,
        g,
        key,
        {
          code: 1,
          signal: null,
          spawnError: null,
          outcome: { sessionId: 'late-session', usage, denials: [], error: null },
        },
        null,
      );
      before.groups[0]!.attempts.find((item) => item.seq === retired.seq)!.usage = usage;
      expect(state).toEqual(before);
      expect(apply).toHaveBeenCalledOnce();
      expect(parts.outside.forget).not.toHaveBeenCalled();
      expect(parts.outside.finish).toHaveBeenCalledWith(state, key);
      expect(parts.actions.discardChanges).not.toHaveBeenCalled();
    },
  );

  it('retains final usage from a timed-out child but never accepts its late report', async () => {
    const { state, g, attempt } = fixture();
    attempt.status = 'failed';
    attempt.finishedAt = 2000;
    attempt.reason = { kind: 'timeout' };
    attempt.awaitingExit = true;
    attempt.report = { verdict: 'done', summary: 'Too late', feedback: null };
    const before = structuredClone({ pending: g.pending, status: g.status });
    const apply = vi.fn(async (_state, event) => {
      transition(state, event, 3000);
    });
    const deps = { context: { apply } } as unknown as Parameters<typeof finishAttempt>[0];
    const parts = {
      outside: { forget: vi.fn(), finish: vi.fn().mockResolvedValue(null) },
      actions: { discardChanges: vi.fn() },
    } as unknown as Parameters<typeof finishAttempt>[1];
    const usage = { inputTokens: 42, outputTokens: 7 };
    await finishAttempt(
      deps,
      parts,
      state,
      g,
      { run: state.run.id, group: g.slug, seq: attempt.seq },
      {
        code: 1,
        signal: null,
        spawnError: null,
        outcome: { sessionId: 'late', usage, denials: [], error: null },
      },
      null,
    );
    expect(attempt.usage).toEqual(usage);
    expect(attempt.awaitingExit).toBeUndefined();
    expect(attempt.status).toBe('failed');
    expect({ pending: g.pending, status: g.status }).toEqual(before);
    expect(parts.outside.forget).not.toHaveBeenCalled();
    expect(parts.outside.finish).toHaveBeenCalledOnce();
    expect(attempt.outsideChangesUnknown).toBe(true);
    expect(parts.actions.discardChanges).not.toHaveBeenCalled();
  });
  it.each(['cancelled', 'failed', 'finished'] as const)(
    'keeps a %s attempt home until its child exits, even on a cleaned run',
    (status) => {
      const { state, g, attempt, folder } = fixture();
      attempt.status = status;
      attempt.awaitingExit = true;
      state.run.cleanedAt = 3000;
      purgeConversations(state, g.slug);
      expect(existsSync(folder)).toBe(true);
      attempt.awaitingExit = false;
      purgeConversations(state, g.slug);
      expect(existsSync(folder)).toBe(false);
      expect(g.attempts).toEqual([attempt]);
    },
  );

  it('forwards the late physical exit before purging without active-attempt side effects', async () => {
    const { state, g, attempt, folder } = fixture();
    attempt.status = 'cancelled';
    attempt.awaitingExit = true;
    state.run.cleanedAt = 3000;
    const apply = vi.fn(async () => {
      expect(existsSync(folder)).toBe(true);
      attempt.awaitingExit = false;
    });
    const dependencies = { context: { apply } } as unknown as Parameters<typeof finishAttempt>[0];
    const parts = {
      actions: { discardChanges: vi.fn() },
      outside: { finish: vi.fn().mockResolvedValue(null), forget: vi.fn() },
    } as unknown as Parameters<typeof finishAttempt>[1];
    const key = { run: state.run.id, group: g.slug, seq: attempt.seq };
    const exit = {
      code: 1,
      signal: null,
      spawnError: null,
      outcome: { sessionId: 'old-id', usage: null, denials: [], error: null },
    };
    await finishAttempt(dependencies, parts, state, g, key, exit, null);
    expect(apply).toHaveBeenCalledWith(state, {
      kind: 'attempt_exited',
      group: g.slug,
      seq: attempt.seq,
      exit: {
        sessionId: 'old-id',
        usage: null,
        failure: null,
        outsideChanges: [],
        outsideChangesUnknown: true,
      },
    });
    expect(parts.actions.discardChanges).not.toHaveBeenCalled();
    expect(parts.outside.finish).toHaveBeenCalledWith(state, key);
    expect(parts.outside.forget).not.toHaveBeenCalled();
    expect(existsSync(folder)).toBe(false);
    await finishAttempt(dependencies, parts, state, g, key, exit, null);
    expect(apply).toHaveBeenCalledOnce();
  });
});
