import { z } from 'zod';
import type { Usage } from '../../types/index.ts';

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const claudeTokens = z.looseObject({
  input_tokens: count.optional(),
  cache_creation_input_tokens: count.optional(),
  output_tokens: count.optional(),
});
const claudeResult = z.looseObject({ type: z.literal('result'), usage: claudeTokens });
const claudeMessage = z.looseObject({
  type: z.literal('assistant'),
  message: z.looseObject({
    id: z.string().optional(),
    // Recognize the response independently of whether its telemetry is usable.
    usage: z.unknown().optional(),
    content: z.array(z.unknown()).optional(),
  }),
});
const step = z.looseObject({
  type: z.enum(['step_finish', 'step-finish']),
  tokens: z.unknown().optional(),
});
const stepTokens = z.looseObject({
  input: count.optional(),
  output: count.optional(),
  reasoning: count.optional(),
  cache: z.looseObject({ write: count.optional() }).optional(),
});
const stepEnvelope = z.looseObject({
  type: z.enum(['step_finish', 'step-finish']),
  part: step,
});

/** Undefined means no new usage envelope; null means its total is unproven, never zero. */
export function observedUsage(source: 'claude' | 'opencode', lost: () => void) {
  const messages = new Map<string | number, Partial<Usage>>();
  let anonymous = 0;
  let final: Partial<Usage> | undefined;
  let total: Partial<Usage> | null = null;
  let full = false;
  return (value: unknown): Partial<Usage> | null | undefined => {
    if (source === 'claude') {
      const result = claudeResult.safeParse(value);
      const message = claudeMessage.safeParse(value);
      const messageTokens = claudeTokens.safeParse(
        message.success ? message.data.message.usage : undefined,
      );
      const tokens = result.success
        ? result.data.usage
        : messageTokens.success
          ? messageTokens.data
          : undefined;
      if (!tokens) {
        if (!message.success) return undefined;
        const { id, content } = message.data.message;
        // Empty envelopes are not responses. An identified/textual response without
        // usage is a missing contribution, not permission to retain the old sum.
        if (id === undefined && !content?.length) return undefined;
        // Another block of an already measured message does not revoke its usage.
        if (id !== undefined && messages.has(id)) return undefined;
      }
      const usage: Partial<Usage> = {
        ...(tokens?.input_tokens === undefined
          ? {}
          : { inputTokens: tokens.input_tokens + (tokens.cache_creation_input_tokens ?? 0) }),
        ...(tokens?.output_tokens === undefined ? {} : { outputTokens: tokens.output_tokens }),
      };
      if (result.success) final = usage;
      else if (message.success && final === undefined) {
        const id = message.data.message.id ?? ++anonymous;
        if (
          (typeof id === 'string' && id.length > 200) ||
          (!messages.has(id) && messages.size >= 128)
        ) {
          if (!full) lost();
          full = true;
          total = null;
          messages.clear();
        }
        if (full) return null;
        messages.set(id, usage);
        total = sum([...messages.values()]);
      }
      return final ?? total;
    }
    const parsedEnvelope = stepEnvelope.safeParse(value);
    const parsed = step.safeParse(value);
    const event = parsedEnvelope.success
      ? parsedEnvelope.data.part
      : parsed.success
        ? parsed.data
        : null;
    if (!event) return undefined;
    const parsedTokens = stepTokens.safeParse(event.tokens);
    const tokens = parsedTokens.success ? parsedTokens.data : {};
    const usage: Partial<Usage> = {
      ...(tokens.input === undefined
        ? {}
        : { inputTokens: tokens.input + (tokens.cache?.write ?? 0) }),
      ...(tokens.output === undefined
        ? {}
        : { outputTokens: tokens.output + (tokens.reasoning ?? 0) }),
    };
    total = total === null ? usage : sum([total, usage]);
    return total;
  };
}

function sum(entries: Partial<Usage>[]): Partial<Usage> {
  const total: Partial<Usage> = {};
  for (const key of ['inputTokens', 'outputTokens'] as const) {
    if (entries.every((entry) => entry[key] !== undefined)) {
      const value = entries.reduce((n, entry) => n + entry[key]!, 0);
      if (Number.isSafeInteger(value)) total[key] = value;
    }
  }
  return total;
}
