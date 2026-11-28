import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCodexRuntime } from '../../../src/feature/agents/clients/codex/runtime.ts';
import { createKiloRuntime } from '../../../src/feature/agents/clients/kilo/runtime.ts';
import { createClineRuntime } from '../../../src/feature/agents/clients/cline/runtime.ts';
import { createCopilotRuntime } from '../../../src/feature/agents/clients/copilot/runtime.ts';
import { conversationContext } from './conversation-context.ts';
import {
  checkpointHistory,
  preservedHistory,
} from '../../../src/feature/runs/services/effects/conversations/history.ts';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

describe.each([
  [createCodexRuntime, 'codex-home/sessions'],
  [createKiloRuntime, 'xdg/data/kilo/sessions'],
  [createClineRuntime, 'data/sessions'],
  [createCopilotRuntime, 'copilot-home/session-state'],
] as const)('history preflight %s', (create, relative) => {
  it('requires real messages of the exact session, not a metadata directory or file', () => {
    const runtime = create();
    const context = conversationContext(runtime.name);
    roots.push(context.root);
    const directory = context.conversationDirectory!;
    const sessions = join(directory, relative);
    const session = join(sessions, 'stored-id');
    mkdirSync(session, { recursive: true });
    writeFileSync(join(session, 'workspace.yaml'), 'summary: metadata only');
    writeFileSync(join(sessions, 'stored-id.json'), '{"id":"stored-id","title":"Task"}');
    writeFileSync(join(sessions, 'foreign-id.jsonl'), '{"role":"user","content":"Foreign"}\n');
    expect(runtime.canResume!(directory, 'stored-id')).toBe(false);
    writeFileSync(
      join(session, 'events.jsonl'),
      '{"type":"session.start","data":{"sessionId":"stored-id"}}\n',
    );
    expect(runtime.canResume!(directory, 'stored-id')).toBe(false);
    writeFileSync(
      join(session, 'events.jsonl'),
      '{"type":"user.message","data":{"content":"Task"}}\n',
    );
    expect(runtime.canResume!(directory, 'stored-id')).toBe(true);
    rmSync(join(session, 'events.jsonl'));
    writeFileSync(
      join(sessions, 'stored-id.jsonl'),
      '{"type":"response_item","payload":{"role":"user","content":[{"type":"input_text","text":"Task"}]}}\n',
    );
    expect(runtime.canResume!(directory, 'stored-id')).toBe(true);
    const history = join(sessions, 'stored-id.jsonl');
    const first = readFileSync(history, 'utf8');
    writeFileSync(history, first + '{"role":"assistant","content":"Completed handoff"}\n');
    expect(preservedHistory(runtime, directory, 'stored-id', 1)).toBe(false);
    checkpointHistory(runtime, directory, 'stored-id', 1);
    expect(preservedHistory(runtime, directory, 'stored-id', 1)).toBe(true);
    expect(preservedHistory(runtime, directory, 'stored-id', 2)).toBe(false);
    writeFileSync(history, first);
    expect(runtime.canResume!(directory, 'stored-id')).toBe(true);
    expect(preservedHistory(runtime, directory, 'stored-id', 1)).toBe(false);
  });
});
