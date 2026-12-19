import { z } from 'zod';
import {
  clip,
  contentText,
  parseLogLine,
  toolCallEntry,
  type OutputParser,
  type TranscriptEntry,
  type Usage,
} from '../../types/index.ts';
import { sessionId } from './history.ts';

const count = z.number().int().nonnegative();
const usageSchema = z.object({ input: count, output: count, cacheWrite: count.optional() });
const event = z.discriminatedUnion('type', [
  z.object({ type: z.literal('compaction_end'), result: z.object({ usage: usageSchema }) }),
  z.object({ type: z.literal('session'), id: sessionId }),
  z.object({
    type: z.literal('message_end'),
    message: z.object({
      role: z.literal('assistant'),
      content: z.unknown(),
      stopReason: z.string().optional(),
      errorMessage: z.string().optional(),
      usage: usageSchema.optional(),
    }),
  }),
  z.object({
    type: z.literal('tool_execution_start'),
    toolCallId: z.string(),
    toolName: z.string(),
    args: z.unknown(),
  }),
  z.object({
    type: z.literal('tool_execution_end'),
    toolCallId: z.string(),
    result: z.object({ content: z.unknown() }),
    isError: z.boolean(),
  }),
]);
function parse(line: string) {
  return event.safeParse(parseLogLine(line)).data;
}
function tokens(u: { input: number; output: number; cacheWrite?: number }): Usage {
  // Pi output includes reasoning, input already excludes cache reads.
  return { inputTokens: u.input + (u.cacheWrite ?? 0), outputTokens: u.output };
}
export function createParser(): OutputParser {
  let id: string | null = null,
    error: string | null = null,
    total: Usage | null = null;
  const usage = () => total && { ...total };
  return {
    push(line) {
      const e = parse(line);
      if (e?.type === 'session') {
        if (id && id !== e.id) error = 'Pi changed the session id';
        else id = e.id;
      }
      if (e?.type !== 'message_end' && e?.type !== 'compaction_end') return;
      const m =
        e.type === 'message_end'
          ? e.message
          : { usage: e.result.usage, stopReason: undefined, errorMessage: undefined };
      if (m.stopReason === 'error' || m.stopReason === 'aborted')
        error = (m.errorMessage ?? m.stopReason).slice(0, 500);
      if (m.usage) {
        const u = tokens(m.usage);
        total = {
          inputTokens: (total?.inputTokens ?? 0) + u.inputTokens,
          outputTokens: (total?.outputTokens ?? 0) + u.outputTokens,
        };
      }
    },
    usage,
    outcome: () => ({ sessionId: id, error, usage: usage(), denials: [] }),
  };
}
export function transcript(lines: string[], times?: (number | null)[]) {
  const entries: TranscriptEntry[] = [];
  for (const [i, line] of lines.entries()) {
    const e = parse(line),
      at = times?.[i] ?? null;
    if (e?.type === 'tool_execution_start')
      entries.push(toolCallEntry(e.toolCallId, e.toolName, e.args, null, at));
    if (e?.type === 'tool_execution_end')
      entries.push({
        kind: 'tool_result',
        id: e.toolCallId,
        text: clip(contentText(e.result.content)),
        error: e.isError,
        at,
      });
    if (e?.type === 'compaction_end')
      entries.push({
        kind: 'result',
        at,
        verdict: null,
        text: 'Context compaction',
        error: false,
        ...tokens(e.result.usage),
      });
    if (e?.type === 'message_end') {
      const m = e.message,
        txt = contentText(m.content);
      if (txt) entries.push({ kind: 'text', text: clip(txt), at });
      entries.push({
        kind: 'result',
        at,
        verdict: null,
        text: m.errorMessage ?? null,
        error: m.stopReason === 'error' || m.stopReason === 'aborted',
        ...(m.usage ? tokens(m.usage) : { inputTokens: null, outputTokens: null }),
      });
    }
  }
  return entries;
}
