import { describe, expect, it } from 'vitest';
import { userMessage } from '../../../../src/feature/agents/types/index.ts';
import { boundedContinuation } from '../../../../src/feature/agents/types/review/continuation-message.ts';
import { transition } from '../../../../src/feature/runs/machine/index.ts';
import { continueAfterMessage } from '../../../../src/feature/runs/machine/steps.ts';
import { applyVariant } from '../../../../src/feature/swarm-config/types/index.ts';
import {
  buildInput,
  continuationForAttempt,
  findingsText,
} from '../../../../src/feature/runs/types/index.ts';
import { temporaryStorage } from '../../storage.ts';
import { config, run } from '../helpers.ts';
import { atReview, finding, group, review, runningAttempt, step } from './helpers.ts';

describe('exact continuation input sources', () => {
  it.each([false, true])(
    'preserves legacy feedback and deduplicates only opt-in v1 (%s)',
    (enabled) => {
      const state = atReview();
      if (enabled) state.run.continuationEnvelope = { version: 1 };
      const findings = [finding('R1', { scenario: 'UNIQUE_FINDING_BODY' })];
      review(state, findings);
      const current = group(state);
      current.pending!.feedback = `Please address these findings:\n\n${findingsText(findings)}\n\nHuman constraint: keep backward compatibility.`;
      const input = buildInput(state.run, current, current.pending!);
      const text = userMessage(input);
      expect(text).toContain('Please address these findings:');
      expect(text).toContain('Human constraint: keep backward compatibility.');
      if (enabled) {
        expect(text.split('UNIQUE_FINDING_BODY')).toHaveLength(2);
        expect(text).toContain('See the current structured handoff.');
      } else {
        expect(input.feedback).toBe(current.pending!.feedback);
        expect(text).toContain(current.pending!.feedback);
        expect(text).not.toContain('See the current structured handoff.');
        expect(input.continuationEnvelope).toBeUndefined();
      }
    },
  );

  it('makes direct human intervention canonical and mandatory even when too large to inline', () => {
    const state = atReview();
    state.run.continuationEnvelope = { version: 1 };
    const current = group(state);
    const message = { text: 'Never discard my edits.\n🙂'.repeat(3000), at: 4321 };
    continueAfterMessage(
      { state, now: 5000, effects: [], checksCancelled: false, pausedRepair: false },
      current,
      runningAttempt(state),
      message,
    );
    const input = buildInput(state.run, current, current.pending!);
    const envelope = input.continuationEnvelope!;
    expect(input.message).toEqual(message);
    expect(envelope.records.find((r) => r.source.kind === 'human-message')).toEqual({
      kind: 'message',
      source: { kind: 'human-message', at: message.at },
      authority: 'canonical',
      value: message,
    });
    const rendered = boundedContinuation(envelope);
    expect(rendered.manifest.mandatorySources).toContainEqual(
      expect.objectContaining({
        source: { kind: 'human-message', at: message.at },
        included: false,
      }),
    );
    delete state.run.continuationEnvelope;
    expect(buildInput(state.run, current, current.pending!).message).toEqual(message);
  });

  it('retains prior direct human prohibitions without a pending message, with one mandatory address', () => {
    const state = atReview();
    state.run.continuationEnvelope = { version: 1 };
    const current = group(state);
    const message = { text: 'Do not delete my work.\n🙂'.repeat(3000), at: 1234 };
    const first = current.attempts[0]!;
    first.input.message = structuredClone(message);
    current.attempts[1]!.input.message = structuredClone(message);
    const pending = { stepIndex: 2, resume: false, feedback: null, humanAnswer: null };
    const target = runningAttempt(state);
    target.input = buildInput(
      state.run,
      {
        ...current,
        attempts: current.attempts.filter((a) => a.seq < target.seq),
      },
      pending,
    );
    const store = temporaryStorage();
    try {
      store.runs.saveRun(state);
      const restored = store.runs.loadRun(state.run.id)!;
      const input = buildInput(restored.run, group(restored), pending);
      expect(input.message).toBeUndefined();
      const envelope = input.continuationEnvelope!;
      const sources = envelope.records.filter((r) => r.source.kind === 'human-message');
      expect(sources).toEqual([
        {
          kind: 'message',
          authority: 'canonical',
          source: { kind: 'human-message', seq: first.seq, at: message.at },
          value: message,
        },
      ]);
      expect(boundedContinuation(envelope).manifest.mandatorySources).toContainEqual(
        expect.objectContaining({
          source: { kind: 'human-message', seq: first.seq, at: message.at },
          included: false,
        }),
      );
      const delivered = continuationForAttempt(
        restored,
        group(restored),
        runningAttempt(restored),
      )!;
      expect(delivered.records.filter((r) => r.source.kind === 'human-message')).toEqual(sources);
    } finally {
      store.database.close();
    }
  });

  it('distinguishes an interrupted commit candidate from a live acknowledgement barrier', () => {
    const state = atReview();
    state.run.continuationEnvelope = { version: 1 };
    const current = group(state);
    const attempt = runningAttempt(state);
    attempt.status = 'finished';
    attempt.report = {
      verdict: 'done',
      summary: 'candidate',
      feedback: null,
      handoff: 'committing',
    };
    const pending = {
      stepIndex: attempt.stepIndex,
      resume: false,
      feedback: null,
      humanAnswer: null,
    };
    let envelope = buildInput(state.run, current, pending).continuationEnvelope!;
    expect(envelope.records.find((r) => r.kind === 'cursor')!.value).toMatchObject({
      pendingHandoff: [attempt.seq],
    });
    attempt.status = 'failed';
    attempt.reason = { kind: 'interrupted' };
    current.status = 'queued';
    envelope = buildInput(state.run, current, pending).continuationEnvelope!;
    expect(envelope.records.find((r) => r.kind === 'cursor')!.value).toMatchObject({
      pendingHandoff: [],
      lastAccepted: expect.anything(),
      interruptedHandoff: [{ seq: attempt.seq, reason: { kind: 'interrupted' } }],
    });
    expect(
      envelope.records
        .filter((r) => r.kind === 'handoff')
        .some((r) => r.source.seq === attempt.seq),
    ).toBe(false);
  });

  it('reads historical instructions from the attempt after switching genuinely distinct variants', () => {
    const text = `swarm:
  specialists:
    old: { name: Old, prompt: 'OLD_SPECIALIST %s' }
    next: { name: Next, prompt: 'NEW_SPECIALIST %s' }
  pipelines:
    feature:
      steps:
        - { id: code, specialist: old, additional_prompt: OLD_ADDITIONAL }
      variants:
        next:
          steps:
            code: { specialist: next, additional_prompt: NEW_ADDITIONAL }
`;
    const state = run(1, { configText: text });
    state.run.continuationEnvelope = { version: 1 };
    step(state);
    const old = runningAttempt(state);
    const original = old.input.prompt;
    transition(
      state,
      {
        kind: 'variant_set',
        variant: 'next',
        config: applyVariant(config(text), 'feature', 'next'),
      },
      3000,
    );
    step(state);
    const next = runningAttempt(state);
    expect(next.input.prompt).toContain('NEW_SPECIALIST');
    expect(next.input.prompt).toContain('NEW_ADDITIONAL');
    expect(original).toContain('OLD_SPECIALIST');
    expect(original).toContain('OLD_ADDITIONAL');
    const store = temporaryStorage();
    try {
      store.runs.saveRun(state);
      const loaded = store.runs.loadRun(state.run.id)!;
      const current = group(loaded);
      const restored = current.attempts.find((a) => a.seq === old.seq)!;
      const envelope = continuationForAttempt(loaded, current, restored)!;
      expect(envelope.records.find((r) => r.source.scope === 'instructions')!.value).toBe(original);
      expect(JSON.stringify(envelope)).not.toContain('NEW_SPECIALIST');
      expect(JSON.stringify(envelope)).not.toContain('NEW_ADDITIONAL');
    } finally {
      store.database.close();
    }
  });

  it('explicitly reports missing historical instructions instead of borrowing current configuration', () => {
    const state = atReview();
    state.run.continuationEnvelope = { version: 1 };
    const current = group(state);
    const attempt = runningAttempt(state);
    attempt.input = buildInput(state.run, current, {
      stepIndex: attempt.stepIndex,
      resume: false,
      feedback: null,
      humanAnswer: null,
    });
    attempt.input.prompt = '';
    const previousDelta = current.attempts.find((a) => a.seq === attempt.seq - 1)!;
    previousDelta.input.prompt = '';
    attempt.input.continuation = {
      generation: previousDelta.seq,
      afterSeq: previousDelta.seq,
      strategyChanged: false,
    };
    const envelope = continuationForAttempt(state, current, attempt)!;
    expect(envelope.records.find((r) => r.source.scope === 'instructions')!.value).toContain(
      'Historical instructions unavailable for this attempt revision',
    );
  });
});
