import { describe, expect, it, vi } from 'vitest';
import {
  preTaskResumeRefusal,
  finishAttempt,
  conversationFailure,
} from '../../../src/feature/runs/services/effects/conversations/outcome.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import type { ProcessExit } from '../../../src/feature/agents/services/index.ts';
import { createCopilotParser } from '../../../src/feature/agents/clients/copilot/parser.ts';
import {
  ensureConversation,
  unavailableConversation,
} from '../../../src/feature/runs/services/effects/conversations.ts';
import { finish, group, run, runningAttempt, step } from './helpers.ts';

function resumed() {
  const state = run(1, {
    configText: `swarm:
  specialists:
    coder: { name: Coder, runtime: codex }
    reviewer: { name: Reviewer }
  pipelines:
    feature:
      steps:
        - { id: code, specialist: coder }
        - { id: review, specialist: reviewer, on_reject: { goto: code, max_rounds: 5, review: { stagnant_rounds: 5 } } }
`,
  });
  step(state);
  finish(state, 'needs_human', { feedback: 'Continue?' });
  transition(state, { kind: 'answer', group: 'group-1', answer: 'Continue' }, 2000);
  step(state);
  return { state, attempt: runningAttempt(state) };
}
const refusal = (): ProcessExit => ({
  code: 1,
  signal: null,
  spawnError: null,
  outcome: { sessionId: null, usage: null, error: 'Session not found: session-1', denials: [] },
});

describe('CLI resume refusals', () => {
  it('restarts only before session initialization/report/model output', () => {
    const { attempt } = resumed();
    expect(preTaskResumeRefusal(attempt, refusal())).toBe(true);
    for (const outcome of [
      { error: 'network timeout' },
      { sessionId: 'foreign-session' },
      { usage: { inputTokens: 1, outputTokens: 1 } },
      { conversationError: 'foreign session was initialized' },
      { usageLimit: { resetsAt: null } },
      { networkError: 'timeout' },
    ]) {
      const exit = refusal();
      Object.assign(exit.outcome, outcome);
      expect(preTaskResumeRefusal(attempt, exit)).toBe(false);
    }
    attempt.report = { verdict: 'done', summary: 'already worked', feedback: null };
    expect(preTaskResumeRefusal(attempt, refusal())).toBe(false);
  });

  it('does not ignore parsed output when token usage is absent', () => {
    const { attempt } = resumed();
    const exit = refusal();
    exit.outcome.reply = 'I already inspected the implementation.';
    expect(exit.outcome.usage).toBeNull();
    expect(preTaskResumeRefusal(attempt, exit)).toBe(false);
    exit.outcome.reply = ' \n\t';
    expect(preTaskResumeRefusal(attempt, exit)).toBe(true);
  });

  it('does not retry a foreign Copilot start masked by a later missing-session error', () => {
    const { attempt } = resumed();
    const parser = createCopilotParser(attempt.resumeSession);
    parser.push(JSON.stringify({ type: 'session.start', data: { sessionId: 'foreign' } }));
    parser.push(JSON.stringify({ type: 'session.error', data: { message: 'Session not found' } }));
    const exit = { ...refusal(), outcome: parser.outcome() };
    expect(exit.outcome.sessionId).toBe('foreign');
    expect(preTaskResumeRefusal(attempt, exit)).toBe(false);
    expect(conversationFailure(attempt, exit, null)).toMatchObject({ kind: 'spawn' });
  });

  it.each([
    ['Session not found: session-1', true],
    ['No session found with ID session-1', true],
    ['Could not find session session-1', true],
    ['Not authorized to access session session-1', false],
    ['Permission denied: session not found', false],
    ['Session failed to initialize', false],
    ['', false],
  ])('classifies a real Copilot pre-start error: %s', (message, expected) => {
    const { attempt } = resumed();
    const parser = createCopilotParser(attempt.resumeSession);
    if (message) parser.push(JSON.stringify({ type: 'session.error', data: { message } }));
    const exit = { ...refusal(), outcome: parser.outcome() };
    expect(exit.outcome.conversationError).toContain('no session start');
    expect(preTaskResumeRefusal(attempt, exit)).toBe(expected);
  });

  it.each(['stored', 'foreign'])('never retries after a %s Copilot start', (start) => {
    const { attempt } = resumed();
    const parser = createCopilotParser(attempt.resumeSession);
    const sessionId = start === 'stored' ? attempt.resumeSession : 'foreign';
    parser.push(JSON.stringify({ type: 'session.start', data: { sessionId } }));
    parser.push(JSON.stringify({ type: 'session.error', data: { message: 'Session not found' } }));
    expect(preTaskResumeRefusal(attempt, { ...refusal(), outcome: parser.outcome() })).toBe(false);
  });

  it.each([
    { type: 'assistant.message', data: { content: 'Already working' } },
    { type: 'tool.execution_start', data: { toolName: 'shell' } },
  ])('does not retry Copilot task activity without start/usage: $type', (event) => {
    const { attempt } = resumed();
    const parser = createCopilotParser(attempt.resumeSession);
    parser.push(JSON.stringify(event));
    parser.push(JSON.stringify({ type: 'session.error', data: { message: 'Session not found' } }));
    expect(preTaskResumeRefusal(attempt, { ...refusal(), outcome: parser.outcome() })).toBe(false);
  });

  it('requires a CLI failure, not a spawn failure, signal or successful exit', () => {
    const { attempt } = resumed();
    for (const changed of [
      { code: 0 },
      { code: null },
      { signal: 'SIGTERM' as const },
      { spawnError: 'ENOENT' },
    ]) {
      expect(preTaskResumeRefusal(attempt, { ...refusal(), ...changed })).toBe(false);
    }
    const denied = refusal();
    denied.outcome.error = 'Not authorized to access session session-1';
    expect(preTaskResumeRefusal(attempt, denied)).toBe(false);
  });

  it('keeps confirmed pre-ID usage/network waits and the legacy refusal behavior', () => {
    const { attempt } = resumed();
    const limited = refusal();
    limited.outcome.usageLimit = { resetsAt: 5000 };
    expect(conversationFailure(attempt, limited, null)).toEqual({
      kind: 'usage_limit',
      resetsAt: 5000,
    });
    expect(conversationFailure(attempt, refusal(), 'API timeout')).toEqual({
      kind: 'network',
      problem: 'API timeout',
    });
    delete attempt.input.review;
    expect(preTaskResumeRefusal(attempt, refusal())).toBe(false);
  });

  it('rebuilds full input on a managed preflight failure, but never on legacy history loss', async () => {
    const { state, attempt } = resumed();
    const runtime = { canResume: vi.fn(() => false) };
    const prepared = {
      state,
      attempt,
      group: group(state),
      runtime,
      key: { run: state.run.id, group: group(state).slug, seq: attempt.seq },
    } as unknown as Parameters<typeof ensureConversation>[1];
    expect(unavailableConversation(prepared)).toBe(true);
    const context = {
      apply: async (_state: unknown, event: Parameters<typeof transition>[1]) => {
        transition(state, event, 3000);
      },
    } as Parameters<typeof ensureConversation>[0];
    await ensureConversation(context, prepared);
    expect(attempt.resumeSession).toBeNull();
    expect(attempt.input.continuation).toBeUndefined();
    expect(attempt.input.prompt).toContain('task 1');
    const legacy = resumed();
    delete legacy.attempt.input.review;
    const legacyPrepared = {
      ...prepared,
      state: legacy.state,
      attempt: legacy.attempt,
      group: group(legacy.state),
    };
    expect(unavailableConversation(legacyPrepared)).toBe(false);
    const apply = vi.fn();
    await ensureConversation(
      { apply } as unknown as Parameters<typeof ensureConversation>[0],
      legacyPrepared,
    );
    expect(apply).not.toHaveBeenCalled();
    expect(legacy.attempt.resumeSession).toBe('session-1');
  });

  it('retires the refused seq and ignores duplicate refusal/late exit after the new spawn', async () => {
    const { state, attempt } = resumed();
    const events: string[] = [];
    const dependencies = {
      context: {
        apply: async (_state: unknown, event: Parameters<typeof transition>[1]) => {
          events.push(event.kind);
          transition(state, event, 3000);
        },
      },
    } as Parameters<typeof finishAttempt>[0];
    const parts = {
      actions: { discardChanges: vi.fn() },
      outside: { finish: async () => [], forget: vi.fn() },
    } as unknown as Parameters<typeof finishAttempt>[1];
    const budget = structuredClone(group(state).rejections);
    await finishAttempt(
      dependencies,
      parts,
      state,
      group(state),
      { run: state.run.id, group: group(state).slug, seq: attempt.seq },
      refusal(),
      null,
    );
    expect(events).toEqual(['conversation_refused']);
    expect(attempt.status).toBe('failed');
    expect(group(state).pending).toMatchObject({ stepIndex: 0, resume: false });
    step(state, 3500);
    const replacement = runningAttempt(state);
    expect(replacement.seq).toBe(3);
    expect(replacement.generation).toBe(3);
    expect(replacement.resumeSession).toBeNull();
    expect(replacement.input.prompt).toContain('task 1');
    expect(group(state).rejections).toEqual(budget);
    const snapshot = structuredClone(replacement);
    transition(
      state,
      { kind: 'conversation_refused', group: group(state).slug, seq: attempt.seq },
      4000,
    );
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: group(state).slug,
        seq: attempt.seq,
        exit: { sessionId: 'old-session', usage: null, failure: null, outsideChanges: [] },
      },
      4500,
    );
    expect(replacement).toEqual(snapshot);
    expect(group(state).attempts).toHaveLength(3);
    await finishAttempt(
      dependencies,
      parts,
      state,
      group(state),
      { run: state.run.id, group: group(state).slug, seq: attempt.seq },
      refusal(),
      null,
    );
    expect(events).toEqual(['conversation_refused']);
    expect(parts.actions.discardChanges).toHaveBeenCalledOnce();
  });
});
