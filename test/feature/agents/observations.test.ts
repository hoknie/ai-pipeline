import { describe, expect, it } from 'vitest';
import { createClaudeParser } from '../../../src/feature/agents/clients/claude/parser.ts';
import { createOpencodeParser } from '../../../src/feature/agents/clients/opencode/parser.ts';
import { checkErrorFingerprint } from '../../../src/feature/agents/clients/policy/check-fingerprint.ts';
import {
  validAgentObservation,
  type AgentObservation,
} from '../../../src/feature/agents/types/index.ts';

describe('normalized structured adapter facts', () => {
  it('uses direct Claude totals to restore complete exit measurement, including genuine zero', () => {
    const parser = createClaudeParser(true);
    expect(createClaudeParser(false).measuredUsage).toBeUndefined();
    expect(parser.measuredUsage!()).toBeNull();
    parser.push('{"type":"assistant","message":{"id":"one","usage":{"input_tokens":4}}}');
    expect(parser.usage()).toEqual({ inputTokens: 4, outputTokens: 0 });
    expect(parser.measuredUsage!()).toBeNull();
    parser.push('{"type":"result","usage":{"input_tokens":0,"output_tokens":0}}');
    expect(parser.measuredUsage!()).toEqual({ inputTokens: 0, outputTokens: 0 });
    parser.push('{"type":"result","usage":{"input_tokens":"invalid"}}');
    expect(parser.measuredUsage!()).toBeNull();
    parser.push('{"type":"result","usage":{"input_tokens":3,"output_tokens":2}}');
    expect(parser.measuredUsage!()).toEqual({ inputTokens: 3, outputTokens: 2 });
  });

  it.each([undefined, null, {}, { input_tokens: 4 }, { output_tokens: -1 }, { input_tokens: '4' }])(
    'does not reuse complete interim Claude usage after an incomplete terminal result: %j',
    (usage) => {
      const parser = createClaudeParser(true);
      parser.push(
        '{"type":"assistant","message":{"id":"one","usage":{"input_tokens":4,"output_tokens":3}}}',
      );
      expect(parser.measuredUsage!()).toEqual({ inputTokens: 4, outputTokens: 3 });
      parser.push(JSON.stringify({ type: 'result', usage }));
      parser.push('{"type":"unknown"}');
      expect(parser.measuredUsage!()).toBeNull();
      parser.push('{"type":"result","usage":{"input_tokens":4,"output_tokens":3}}');
      expect(parser.measuredUsage!()).toEqual({ inputTokens: 4, outputTokens: 3 });
    },
  );

  it.each([1, 200])(
    're-emits unchanged direct usage after %s unpaired tool results, not on unrelated output (R25)',
    (results) => {
      const parser = createClaudeParser(true);
      parser.push(
        '{"type":"assistant","message":{"id":"one","usage":{"input_tokens":2,"output_tokens":3}}}',
      );
      parser.observations!();
      parser.push(
        JSON.stringify({
          type: 'user',
          message: {
            content: Array.from({ length: results }, (_, i) => ({
              type: 'tool_result',
              tool_use_id: `missing-${i}`,
            })),
          },
        }),
      );
      expect(parser.observations!().every((fact) => fact.kind === 'telemetry_loss')).toBe(true);
      parser.push('{"type":"unknown"}');
      expect(parser.observations!()).toEqual([]);
      parser.push('{"type":"result","usage":{"input_tokens":2,"output_tokens":3}}');
      expect(parser.observations!().map((fact) => [fact.kind, fact.value])).toEqual([
        ['input_tokens', 2],
        ['output_tokens', 3],
      ]);
      parser.push('{"type":"result","usage":{"input_tokens":2,"output_tokens":3}}');
      expect(parser.observations!().map((fact) => [fact.kind, fact.value])).toEqual([
        ['input_tokens', 2],
        ['output_tokens', 3],
      ]);
    },
  );

  it('does not retain oversized usage message identifiers in the bounded observation tracker', () => {
    const parser = createClaudeParser(true);
    parser.push(
      JSON.stringify({
        type: 'assistant',
        message: { id: 'secret'.repeat(1000), usage: { input_tokens: 1, output_tokens: 1 } },
      }),
    );
    expect(parser.observations!().map((f) => f.kind)).toEqual(['telemetry_loss']);
    parser.push(
      '{"type":"assistant","message":{"id":"small","usage":{"input_tokens":1,"output_tokens":1}}}',
    );
    expect(parser.observations!()).toEqual([]);
    parser.push('{"type":"result","usage":{"input_tokens":1,"output_tokens":1}}');
    expect(parser.observations!().map((f) => [f.kind, f.value])).toEqual([
      ['input_tokens', 1],
      ['output_tokens', 1],
    ]);
  });

  it('bounds additional usage tracking and can still accept a directly confirmed final total', () => {
    const parser = createClaudeParser(true);
    const facts: AgentObservation[] = [];
    for (let i = 0; i < 140; i++) {
      parser.push(
        JSON.stringify({
          type: 'assistant',
          message: { id: `secret-${i}`, usage: { input_tokens: 1, output_tokens: 1 } },
        }),
      );
      facts.push(...parser.observations!());
    }
    expect(facts.filter((f) => f.kind === 'telemetry_loss')).toHaveLength(1);
    expect(facts.filter((f) => f.kind === 'input_tokens').at(-2)?.value).toBe(128);
    expect(facts.filter((f) => f.kind === 'input_tokens').at(-1)?.value).toBeNull();
    expect(facts.filter((f) => f.kind === 'output_tokens').at(-1)?.value).toBeNull();
    parser.push('{"type":"unknown"}');
    expect(parser.observations!()).toEqual([]);
    parser.push('{"type":"result","usage":{"input_tokens":140,"output_tokens":140}}');
    expect(parser.observations!().map((f) => [f.kind, f.value])).toEqual([
      ['input_tokens', 140],
      ['output_tokens', 140],
    ]);
    expect(JSON.stringify(facts)).not.toContain('secret-');
  });

  it('does not treat missing OpenCode step counters as zero in a later cumulative total', () => {
    for (const tokens of [null, {}, { input: 7 }]) {
      const parser = createOpencodeParser(true);
      parser.push(JSON.stringify({ type: 'step_finish', tokens }));
      parser.observations!();
      parser.push(JSON.stringify({ type: 'step_finish', tokens: { input: 2, output: 3 } }));
      expect(parser.observations!().map((f) => [f.kind, f.value])).toEqual(
        tokens && 'input' in tokens ? [['input_tokens', 9]] : [],
      );
    }
  });

  it('preserves observed usage but requires a matching finish for an open OpenCode step', () => {
    const parser = createOpencodeParser(true);
    const push = (event: object) => parser.push(JSON.stringify(event));
    push({ type: 'step_finish', tokens: { input: 7, output: 3 } });
    expect(parser.measuredUsage!()).toEqual({ inputTokens: 7, outputTokens: 3 });
    parser.observations!();
    push({ type: 'step_start', sessionID: 's', part: { type: 'step-start', messageID: 'm' } });
    expect(parser.measuredUsage!()).toBeNull();
    expect(parser.observations!()).toEqual([]);
    for (const messageID of ['other', undefined]) {
      push({ type: 'step_finish', sessionID: 's', messageID, tokens: { input: 2, output: 1 } });
      expect(parser.measuredUsage!()).toBeNull();
    }
    push({ type: 'step_finish', sessionID: 's', messageID: 'm', tokens: { input: 1, output: 0 } });
    expect(parser.measuredUsage!()).toEqual({ inputTokens: 12, outputTokens: 5 });
  });

  it.each([
    { create: createClaudeParser, event: { type: 'result', usage: {} }, expected: [] },
    { create: createClaudeParser, event: { type: 'result' }, expected: [] },
    {
      create: createClaudeParser,
      event: { type: 'result', usage: { input_tokens: 7 } },
      expected: [['input_tokens', 7]],
    },
    {
      create: createClaudeParser,
      event: { type: 'result', usage: { output_tokens: 0 } },
      expected: [['output_tokens', 0]],
    },
    {
      create: createClaudeParser,
      event: { type: 'result', usage: { input_tokens: 0, output_tokens: 0 } },
      expected: [
        ['input_tokens', 0],
        ['output_tokens', 0],
      ],
    },
    {
      create: createClaudeParser,
      event: { type: 'assistant', message: { usage: {} } },
      expected: [],
    },
    {
      create: createClaudeParser,
      event: { type: 'assistant', message: { usage: { output_tokens: 3 } } },
      expected: [['output_tokens', 3]],
    },
    { create: createOpencodeParser, event: { type: 'step_finish', tokens: null }, expected: [] },
    { create: createOpencodeParser, event: { type: 'step_finish', tokens: {} }, expected: [] },
    {
      create: createOpencodeParser,
      event: { type: 'step_finish', part: { type: 'step-finish', tokens: null } },
      expected: [],
    },
    {
      create: createOpencodeParser,
      event: { type: 'step_finish', tokens: { input: 7 } },
      expected: [['input_tokens', 7]],
    },
    {
      create: createOpencodeParser,
      event: { type: 'step_finish', tokens: { output: 0 } },
      expected: [['output_tokens', 0]],
    },
    {
      create: createOpencodeParser,
      event: { type: 'step_finish', tokens: { input: 0, output: 0 } },
      expected: [
        ['input_tokens', 0],
        ['output_tokens', 0],
      ],
    },
  ])('reports only confirmed usage fields: $event', ({ create, event, expected }) => {
    const parser = create(true);
    const legacy = create(false);
    const line = JSON.stringify(event);
    parser.push(line);
    legacy.push(line);
    expect(parser.observations!().map((fact) => [fact.kind, fact.value])).toEqual(expected);
    expect(parser.usage()).toEqual(legacy.usage());
    expect(parser.measuredUsage!()).toEqual(
      expected.length === 2 ? { inputTokens: 0, outputTokens: 0 } : null,
    );
    expect(parser.outcome()).toEqual(legacy.outcome());
  });

  it('bounds a single oversized structured envelope and reports telemetry loss', () => {
    const parser = createClaudeParser(true);
    parser.push(
      JSON.stringify({
        type: 'assistant',
        message: {
          content: Array.from({ length: 1000 }, (_, i) => ({
            type: 'tool_use',
            id: `raw-secret-${i}`,
            name: 'Read',
          })),
        },
      }),
    );
    const facts = parser.observations!();
    expect(facts).toHaveLength(128);
    expect(facts.at(-1)!.kind).toBe('telemetry_loss');
    expect(JSON.stringify(facts)).not.toContain('raw-secret');
    expect(facts.at(-1)!.ordinal).toBeGreaterThan(128);
  });
  it('uses numeric private spans, no raw tool ids, arguments, paths or output', () => {
    const parser = createClaudeParser(true);
    parser.push(
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: '/private/secret',
              name: 'Read',
              input: { path: '/private/token' },
            },
          ],
        },
      }),
    );
    parser.push(
      JSON.stringify({
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: '/private/secret', content: 'Bearer secret' },
          ],
        },
      }),
    );
    const facts = parser.observations!();
    expect(facts.map((f) => [f.kind, f.boundary])).toEqual([
      ['read', 'point'],
      ['tool', 'begin'],
      ['tool', 'end'],
    ]);
    expect(facts[1]!.span).toBe(facts[2]!.span);
    expect(JSON.stringify(facts)).not.toMatch(/private|Bearer|secret|path|input/);
    expect(parser.observations!()).toEqual([]);
  });
  it.each([createClaudeParser, createOpencodeParser])(
    'does not invent telemetry from unknown formats or missing timestamps',
    (create) => {
      const parser = create(true);
      parser.push('tool took 1s, model took 30s');
      parser.push('{"type":"unknown","latency":42}');
      expect(parser.observations!()).toEqual([]);
      expect(parser.observationCapabilities).toMatchObject({ inference: false, network: false });
    },
  );
  it('marks explicit compaction only, not a large context or silence', () => {
    const parser = createClaudeParser(true);
    parser.push('{"type":"system","subtype":"compact_boundary"}');
    expect(parser.observations!().map((f) => f.kind)).toEqual(['compaction']);
    const open = createOpencodeParser(true);
    open.push(
      '{"type":"tool_use","part":{"type":"tool","callID":"opaque","tool":"read","state":{"status":"running"}}}',
    );
    open.push(
      '{"type":"tool_use","part":{"type":"tool","callID":"opaque","tool":"read","state":{"status":"completed"}}}',
    );
    expect(open.observations!().map((f) => f.kind)).toEqual(['read', 'tool', 'tool']);
    expect(open.observationCapabilities!.compaction).toBe(false);
  });
  it.each([createClaudeParser, createOpencodeParser])(
    'keeps legacy parsers observation-free unless explicitly enabled',
    (create) => {
      for (const enabled of [undefined, false]) {
        const parser = create(enabled);
        parser.push('{"type":"system","subtype":"compact_boundary"}');
        expect(parser.observations).toBeUndefined();
        expect(parser.observationCapabilities).toBeUndefined();
      }
      expect(create(true).observations).toBeTypeOf('function');
    },
  );
  it('ignores nested OpenCode tool payloads that claim step-finish usage', () => {
    const parser = createOpencodeParser(true);
    const finish = { type: 'step-finish', tokens: { input: 7, output: 3 } };
    for (const event of [
      { type: 'tool_use', part: { type: 'tool', state: { output: finish } } },
      { type: 'tool_result', result: finish },
      { type: 'text', part: finish },
      { type: 'unknown', nested: { part: finish } },
    ]) {
      parser.push(JSON.stringify(event));
      expect(parser.usage()).toBeNull();
      expect(parser.observations!()).toEqual([]);
    }
    parser.push(JSON.stringify({ type: 'step_finish', part: finish }));
    expect(parser.usage()).toEqual({ inputTokens: 7, outputTokens: 3 });
    expect(parser.observations!().map((fact) => fact.kind)).toEqual([
      'input_tokens',
      'output_tokens',
    ]);
    parser.push(JSON.stringify(finish));
    expect(parser.usage()).toEqual({ inputTokens: 14, outputTokens: 6 });
  });
  it.each([createClaudeParser, createOpencodeParser])(
    'emits only changed confirmed usage, never usage on unrelated output',
    (create) => {
      const parser = create(true);
      const claude = create === createClaudeParser;
      const usage = (input: number, output: number) =>
        JSON.stringify(
          claude
            ? {
                type: 'assistant',
                message: { id: 'm', usage: { input_tokens: input, output_tokens: output } },
              }
            : { type: 'step_finish', part: { type: 'step-finish', tokens: { input, output } } },
        );
      parser.push('{"type":"unknown"}');
      expect(parser.observations!()).toEqual([]);
      parser.push(usage(7, 3));
      expect(parser.observations!().map((fact) => [fact.kind, fact.value])).toEqual([
        ['input_tokens', 7],
        ['output_tokens', 3],
      ]);
      for (let i = 0; i < 200; i++) parser.push('{"type":"unknown"}');
      expect(parser.observations!()).toEqual([]);
      parser.push(usage(claude ? 7 : 0, claude ? 4 : 1));
      expect(parser.observations!().map((fact) => [fact.kind, fact.value])).toEqual([
        ['output_tokens', 4],
      ]);
      parser.push(usage(claude ? 7 : 0, claude ? 4 : 0));
      expect(parser.observations!()).toEqual([]);
    },
  );
  it('rejects incompatible source, kind, boundary and waiting claims', () => {
    const base: AgentObservation = {
      v: 1,
      parser: 1,
      source: 'claude',
      ordinal: 1,
      kind: 'tool',
      boundary: 'begin',
      span: 1,
      waiting: true,
    };
    expect(validAgentObservation(base)).toBe(true);
    expect(validAgentObservation({ ...base, boundary: 'end' })).toBe(true);
    for (const patch of [
      { source: 'daemon' },
      { boundary: 'point' },
      { waiting: 'true' },
      { kind: 'queue' },
      { kind: 'process' },
      { kind: 'check' },
      { kind: 'repeated_check', boundary: 'point' },
      { kind: 'output', boundary: 'point', span: undefined },
      { kind: 'input_tokens', boundary: 'point', span: undefined, value: 1 },
    ])
      expect(validAgentObservation({ ...base, ...patch } as AgentObservation)).toBe(false);
    const point: AgentObservation = {
      v: 1,
      parser: 1,
      source: 'opencode',
      ordinal: 1,
      kind: 'input_tokens',
      boundary: 'point',
      value: 0,
    };
    expect(validAgentObservation(point)).toBe(true);
    expect(validAgentObservation({ ...point, value: null })).toBe(true);
    expect(validAgentObservation({ ...point, kind: 'output_tokens', value: null })).toBe(true);
    for (const kind of ['diff_bytes', 'telemetry_loss', 'read', 'output'] as const)
      expect(validAgentObservation({ ...point, kind, value: null })).toBe(false);
    expect(validAgentObservation({ ...point, value: undefined })).toBe(false);
    expect(validAgentObservation({ ...point, kind: 'compaction' })).toBe(false);
    expect(validAgentObservation({ ...point, kind: 'repeated_check' })).toBe(false);
    expect(validAgentObservation({ ...point, source: 'daemon', kind: 'repeated_check' })).toBe(
      false,
    );
    expect(
      validAgentObservation({ ...base, source: 'daemon', kind: 'check', waiting: false }),
    ).toBe(true);
  });
  it('normalizes only reliable structured causes, not arbitrary stderr', () => {
    const base = {
      parser: 'aip-check-v1',
      checkId: 'unit',
      testId: 'parser.returns',
      causeClass: 'assertion',
      causeCode: 'expected_2_received_3',
    };
    const first = checkErrorFingerprint({ ...base, path: '/tmp/a/test.ts', timestamp: '12:00' });
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(checkErrorFingerprint({ ...base, path: '/tmp/b/test.ts', timestamp: '13:00' })).toBe(
      first,
    );
    expect(checkErrorFingerprint({ ...base, causeCode: 'expected_2_received_4' })).not.toBe(first);
    expect(checkErrorFingerprint('arbitrary failing stderr')).toBeNull();
    expect(checkErrorFingerprint({ ...base, parser: 'unknown' })).toBeNull();
    expect(checkErrorFingerprint({ checkId: 'unit' })).toBeNull();
  });
});
