import { expect, it } from 'vitest';
import { createClaudeParser } from '../../src/feature/agents/clients/claude/parser.ts';
import { observationBuffer } from '../../src/feature/runs/services/effects/observations/buffer.ts';
import type { Event } from '../../src/feature/runs/machine/index.ts';
import { fixture, readPersisted } from './observations-usage-helpers.ts';

const usage = (id: string, input_tokens: number, output_tokens: number) => ({
  type: 'assistant',
  message: { id, usage: { input_tokens, output_tokens } },
});

it.each(
  (['late-message', 'direct-final'] as const).flatMap((recovery) =>
    [
      { missing: 'absent', fields: {} },
      { missing: 'null', fields: { usage: null } },
      { missing: 'invalid', fields: { usage: { input_tokens: 'unavailable', output_tokens: 3 } } },
    ].map(({ missing, fields }) => ({ recovery, missing, fields })),
  ),
)(
  'keeps a Claude response with $missing usage unknown until $recovery proof (R26/R28)',
  async ({ recovery, fields }) => {
    const { state, attempt, push } = fixture(createClaudeParser);
    const read = () => readPersisted(state, attempt.seq);
    push(usage('A', 2, 3));
    const known = await read();
    expect(known.observations!.activity).toEqual({ input_tokens: 2, output_tokens: 3 });
    expect(known.unknownFields).not.toContain('input_tokens');
    expect(known.unknownFields).not.toContain('output_tokens');
    const timing = structuredClone(attempt.observations!.durations);
    push({
      type: 'assistant',
      message: { id: 'B', content: [{ type: 'text', text: 'answer' }], ...fields },
    });
    const missing = await read();
    expect(missing.observations!.activity).toEqual({});
    expect([...missing.unknownFields].sort()).toEqual(
      [...known.unknownFields, 'input_tokens', 'output_tokens'].sort(),
    );
    push(usage('C', 5, 7));
    const incomplete = await read();
    expect(incomplete.observations!.activity).toEqual({});
    expect(incomplete.unknownFields).toEqual(missing.unknownFields);
    push(
      recovery === 'late-message'
        ? usage('B', 11, 13)
        : { type: 'result', usage: { input_tokens: 18, output_tokens: 23 } },
    );
    const restored = await read();
    expect(restored.observations!.activity).toEqual({ input_tokens: 18, output_tokens: 23 });
    expect(restored.unknownFields).toEqual(known.unknownFields);
    expect(restored.observations!.durations).toEqual(timing);
    expect(restored.observations!.intervals).toEqual([]);
    // Another content block of an already measured ID does not erase its proof.
    push({
      type: 'assistant',
      message: { id: 'B', content: [{ type: 'text', text: 'more' }], ...fields },
    });
    expect(await read()).toEqual(restored);
  },
);

it('restores an equal direct final after real downstream buffer loss with serial held (R27)', async () => {
  const { state, attempt, parser, legacy, apply } = fixture(createClaudeParser);
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(job: () => Promise<T>) => {
    const next = tail.then(job);
    tail = next;
    return next;
  };
  const batches: Event[] = [];
  const enqueue = observationBuffer(
    {
      serial,
      apply: async (_state, event) => {
        batches.push(event);
        apply(event);
      },
    },
    state,
    { run: state.run.id, group: 'group-1', seq: attempt.seq },
  );
  let at = 0;
  const feed = (event: unknown) => {
    const line = JSON.stringify(event);
    parser.push(line);
    legacy.push(line);
    const facts = parser.observations!();
    expect(facts.some((fact) => fact.kind === 'telemetry_loss')).toBe(false);
    for (const fact of facts) enqueue({ epoch: 'usage', at: ++at, fact });
    expect(parser.usage()).toEqual(legacy.usage());
    expect(parser.outcome()).toEqual(legacy.outcome());
    return facts.length;
  };
  const drain = async () => {
    await serial(async () => undefined);
    await Promise.resolve();
  };
  const read = () => readPersisted(state, attempt.seq);
  feed(usage('A', 2, 3));
  await drain();
  const known = await read();
  expect(known.observations!.activity).toEqual({ input_tokens: 2, output_tokens: 3 });
  expect(known.unknownFields).not.toContain('input_tokens');
  expect(known.unknownFields).not.toContain('output_tokens');
  const hold = Promise.withResolvers<void>();
  void serial(() => hold.promise);
  let facts = 0;
  for (let i = 0; i < 70; i++) {
    facts += feed({
      ...usage(`tool-${i}`, 0, 0),
      message: {
        ...usage(`tool-${i}`, 0, 0).message,
        content: [{ type: 'tool_use', id: `call-${i}`, name: 'Read' }],
      },
    });
    facts += feed({
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: `call-${i}` }],
      },
    });
  }
  expect(facts).toBe(210);
  expect(batches).toHaveLength(1);
  expect(await read()).toEqual(known);
  hold.resolve();
  await drain();
  const lost = await read();
  expect(batches).toHaveLength(2);
  expect(batches[1]).toMatchObject({
    kind: 'attempt_observation',
    batch: expect.arrayContaining([
      expect.objectContaining({
        fact: expect.objectContaining({
          source: 'claude',
          kind: 'telemetry_loss',
          value: 82,
        }),
      }),
    ]),
  });
  expect(lost.observations!.activity).toEqual({ read: 43 });
  expect([...lost.unknownFields].sort()).toEqual(
    [
      ...known.unknownFields.filter((field) => !['read', 'wait'].includes(field)),
      'coverage',
      'input_tokens',
      'output_tokens',
    ].sort(),
  );
  const timing = structuredClone(attempt.observations!.durations);
  const intervals = structuredClone(attempt.observations!.intervals);
  expect(feed({ type: 'result', usage: { input_tokens: 2, output_tokens: 3 } })).toBe(2);
  await drain();
  const restored = await read();
  expect(restored.observations!.activity).toEqual({ read: 43, input_tokens: 2, output_tokens: 3 });
  expect(restored.unknownFields).not.toContain('input_tokens');
  expect(restored.unknownFields).not.toContain('output_tokens');
  expect(restored.unknownFields).toEqual(
    lost.unknownFields.filter((field) => !['input_tokens', 'output_tokens'].includes(field)),
  );
  expect(restored.observations!.coverage).toBe('partial');
  expect(restored.observations!.durations).toEqual(timing);
  expect(restored.observations!.intervals).toEqual(intervals);
});
