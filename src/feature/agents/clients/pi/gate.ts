import { z } from 'zod';
import {
  decideToolCall,
  toolPolicySchema,
  type ToolCall,
  type ToolPolicy,
} from '../policy/index.ts';

const event = z.object({ toolName: z.string(), input: z.record(z.string(), z.unknown()) });
function action(policy: ToolPolicy, name: string, input: Record<string, unknown>): ToolCall {
  const path = input.path;
  if (name === 'bash') return { kind: 'shell', command: input.command, cwd: input.cwd };
  if (name === 'read' || name === 'edit' || name === 'write') {
    // Pi expands ~ and strips @ prefixes. Never validate a different path.
    if (typeof path === 'string' && path.length && !/^[@~]/.test(path))
      return { kind: name === 'read' ? 'read' : 'write', path };
  }
  for (const server of [policy.server, ...policy.servers]) {
    const prefix = 'mcp__' + server + '__';
    if (name.startsWith(prefix)) return { kind: 'mcp', server, tool: name.slice(prefix.length) };
  }
  return { kind: 'other', name };
}
export function decide(raw: unknown, request: unknown) {
  const p = toolPolicySchema.safeParse(raw),
    e = event.safeParse(request);
  if (!p.success || !e.success) return { block: true, reason: 'Invalid Pi tool request' };
  const result = decideToolCall(p.data, action(p.data, e.data.toolName, e.data.input));
  return { block: !result.allow, reason: result.reason };
}
