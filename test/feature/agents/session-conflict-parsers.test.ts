import { describe, expect, it } from 'vitest';
import { createCopilotParser } from '../../../src/feature/agents/clients/copilot/parser.ts';
import { createClineParser } from '../../../src/feature/agents/clients/cline/parser.ts';
import { createOpencodeParser } from '../../../src/feature/agents/clients/opencode/parser.ts';

describe('authoritative CLI conversation observations', () => {
  it.each([
    {
      name: 'copilot',
      create: createCopilotParser,
      event: (id: string) => ({ type: 'session.start', data: { sessionId: id } }),
    },
    {
      name: 'cline',
      create: createClineParser,
      event: (id: string) => ({ type: 'task', taskId: id }),
    },
    {
      name: 'opencode',
      create: createOpencodeParser,
      event: (id: string) => ({
        type: 'text',
        sessionID: id,
        part: { type: 'text', text: 'hello' },
      }),
    },
  ])('$name exposes every A→B→A observation to the supervisor', ({ create, event }) => {
    const parser = create();
    for (const id of ['A', 'B', 'A']) {
      parser.push(JSON.stringify(event(id)));
      expect(parser.outcome().sessionId).toBe(id);
    }
  });

  it('does not hide a conflicting resumed Copilot identity behind its error', () => {
    const parser = createCopilotParser('A');
    parser.push(JSON.stringify({ type: 'session.start', data: { sessionId: 'B' } }));
    expect(parser.outcome().sessionId).toBe('B');
    expect(parser.outcome().conversationError).toMatch(/not the stored conversation A/);
  });

  it('ignores OpenCode tool arguments, results and nested child session IDs', () => {
    const parser = createOpencodeParser();
    const tool = {
      type: 'tool_use',
      part: {
        type: 'tool',
        state: { input: { sessionID: 'child' }, output: { sessionId: 'foreign' } },
      },
    };
    parser.push(JSON.stringify(tool));
    expect(parser.outcome().sessionId).toBeNull();
    parser.push(JSON.stringify({ ...tool, sessionID: 'A' }));
    expect(parser.outcome().sessionId).toBe('A');
    parser.push(JSON.stringify(tool));
    expect(parser.outcome().sessionId).toBe('A');
    parser.push(
      JSON.stringify({ type: 'text', sessionID: 'B', part: { type: 'text', text: 'reply' } }),
    );
    expect(parser.outcome().sessionId).toBe('B');
  });
});
