import { describe, expect, it } from 'vitest';
import { createClaudeParser } from '../../src/feature/agents/clients/claude/parser.ts';
import { createOpencodeParser } from '../../src/feature/agents/clients/opencode/parser.ts';
import { transition } from '../../src/feature/runs/machine/index.ts';
import { temporaryStorage } from '../feature/storage.ts';
import { fixture, readAll, readPersisted } from './observations-usage-helpers.ts';

describe('cumulative token reliability through parser, transition, persistence and reads', () => {
  it.each([
    { tokens: { input: 5 }, known: { input_tokens: 7 }, unknown: ['output_tokens'] },
    { tokens: { output: 5 }, known: { output_tokens: 8 }, unknown: ['input_tokens'] },
    { tokens: {}, known: {}, unknown: ['input_tokens', 'output_tokens'] },
    { tokens: null, known: {}, unknown: ['input_tokens', 'output_tokens'] },
  ])(
    'invalidates only incomplete totals after a full step: $tokens',
    async ({ tokens, known, unknown }) => {
      const { state, attempt, push } = fixture();
      push({ type: 'step_finish', tokens: { input: 2, output: 3 } });
      expect(attempt.observations!.activity).toEqual({ input_tokens: 2, output_tokens: 3 });
      push({ type: 'step_finish', tokens });
      const view = await readAll(state, attempt.seq);
      expect(view.observations!.activity).toEqual(known);
      for (const field of unknown) expect(view.unknownFields).toContain(field);
      for (const field of Object.keys(known)) expect(view.unknownFields).not.toContain(field);
      // Later complete steps cannot supply the missing contribution of an earlier step.
      push({ type: 'step_finish', tokens: { input: 0, output: 0 } });
      expect(attempt.observations!.activity).toEqual(known);
      const store = temporaryStorage();
      try {
        store.runs.saveRun(state);
        expect(await readAll(store.runs.loadRun(state.run.id)!, attempt.seq)).toEqual(view);
      } finally {
        store.database.close();
      }
    },
  );

  it('retains measured zero and restores unknown only from a directly confirmed Claude total', async () => {
    const { state, attempt, push } = fixture(createClaudeParser);
    push({
      type: 'assistant',
      message: { id: 'one', usage: { input_tokens: 2, output_tokens: 3 } },
    });
    push({ type: 'assistant', message: { id: 'two', usage: { input_tokens: 5 } } });
    expect((await readAll(state, attempt.seq)).observations!.activity).toEqual({ input_tokens: 7 });
    push({ type: 'result', usage: { input_tokens: 7, output_tokens: 0 } });
    const view = await readAll(state, attempt.seq);
    expect(view.observations!.activity).toEqual({ input_tokens: 7, output_tokens: 0 });
    expect(view.unknownFields).not.toContain('output_tokens');
  });

  it('does not require a timestamp to invalidate an unproven token total', async () => {
    const { state, attempt, push } = fixture();
    push({ type: 'step_finish', tokens: { input: 2, output: 3 } });
    push({ type: 'step_finish', tokens: {} }, null);
    const view = await readAll(state, attempt.seq);
    expect(view.observations!.activity).toEqual({});
    expect(view.unknownFields).toEqual(expect.arrayContaining(['input_tokens', 'output_tokens']));
  });

  it.each([null, -1, NaN, 0])(
    'accepts ordinal-confirmed numeric totals without inventing time at %s (R24)',
    async (at) => {
      for (const [tokens, known, unknown] of [
        [{ input: 5 }, { input_tokens: 7 }, 'output_tokens'],
        [{ output: 5 }, { output_tokens: 8 }, 'input_tokens'],
      ] as const) {
        const { state, attempt, push } = fixture();
        push({ type: 'step_finish', tokens: { input: 2, output: 3 } });
        const before = structuredClone(attempt.observations!);
        push({ type: 'step_finish', tokens }, at);
        const view = await readPersisted(state, attempt.seq);
        expect(view.observations!.activity).toEqual(known);
        expect(view.unknownFields).toContain(unknown);
        expect(view.unknownFields).not.toContain(Object.keys(known)[0]);
        expect(view.observations).toMatchObject({
          coverage: 'partial',
          lastAt: before.lastAt,
          events: before.events,
          durations: before.durations,
          intervals: before.intervals,
          watermark: { opencode: 4 },
        });
        expect(view.unknownFields).toEqual(expect.arrayContaining(['inference', 'network']));
      }
    },
  );

  it.each([null, 5])(
    'restores unchanged explicit Claude totals after loss at %s, never from unrelated output (R25)',
    async (at) => {
      const { state, attempt, push } = fixture(createClaudeParser);
      push({
        type: 'assistant',
        message: { id: 'one', usage: { input_tokens: 2, output_tokens: 3 } },
      });
      push({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'missing-begin' }] },
      });
      const lost = await readPersisted(state, attempt.seq);
      expect(lost.observations!.activity).toEqual({});
      expect(lost.unknownFields).toEqual(expect.arrayContaining(['input_tokens', 'output_tokens']));
      for (const event of [{ type: 'unknown' }, { type: 'assistant', message: { content: [] } }]) {
        push(event);
        expect(await readPersisted(state, attempt.seq)).toEqual(lost);
      }
      push({ type: 'result', usage: { input_tokens: 2, output_tokens: 3 } }, at);
      const restored = await readPersisted(state, attempt.seq);
      expect(restored.observations!.activity).toEqual({ input_tokens: 2, output_tokens: 3 });
      expect(restored.unknownFields).not.toContain('input_tokens');
      expect(restored.unknownFields).not.toContain('output_tokens');
      expect(restored.observations!.durations).toEqual({});
      expect(restored.observations!.coverage).toBe('partial');
      push({ type: 'result', usage: { input_tokens: 2, output_tokens: 3 } });
      const repeated = await readPersisted(state, attempt.seq);
      expect(repeated.observations!.activity).toEqual(restored.observations!.activity);
      expect(repeated.unknownFields).toEqual(restored.unknownFields);
      expect(repeated.observations!.durations).toEqual(restored.observations!.durations);
    },
  );

  it('invalidates both totals when the bounded tracker loses its cumulative proof', async () => {
    const { state, attempt, push } = fixture(createClaudeParser);
    for (let i = 0; i < 129; i++) {
      push({
        type: 'assistant',
        message: {
          id: `message-${i}`,
          usage: { input_tokens: 2, output_tokens: 3 },
        },
      });
    }
    const view = await readAll(state, attempt.seq);
    expect(view.observations!.activity.input_tokens).toBeUndefined();
    expect(view.observations!.activity.output_tokens).toBeUndefined();
    expect(view.unknownFields).toEqual(expect.arrayContaining(['input_tokens', 'output_tokens']));
    push({ type: 'result', usage: { input_tokens: 258, output_tokens: 387 } });
    const final = await readAll(state, attempt.seq);
    expect(final.observations!.activity).toEqual({ input_tokens: 258, output_tokens: 387 });
    expect(final.unknownFields).not.toContain('input_tokens');
    expect(final.unknownFields).not.toContain('output_tokens');
  });

  it.each(['telemetry_loss', 'output'] as const)(
    'does not retain totals across a lost invalidation (%s)',
    async (kind) => {
      const { state, attempt, push } = fixture();
      push({ type: 'step_finish', tokens: { input: 2, output: 3 } });
      transition(
        state,
        {
          kind: 'attempt_observation',
          group: 'group-1',
          seq: attempt.seq,
          stamp: {
            epoch: 'usage',
            at: null,
            fact: {
              v: 1,
              parser: 1,
              source: 'opencode',
              ordinal: kind === 'output' ? 4 : 3,
              kind,
              boundary: 'point',
            },
          },
        },
        2000,
      );
      const view = await readAll(state, attempt.seq);
      expect(view.observations!.activity).toEqual({});
      expect(view.unknownFields).toEqual(expect.arrayContaining(['input_tokens', 'output_tokens']));
    },
  );
});
