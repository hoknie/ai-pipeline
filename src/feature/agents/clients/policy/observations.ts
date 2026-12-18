import { z } from 'zod';
import { observedUsage } from './observed-usage.ts';
import type {
  AgentObservation,
  ObservationCapabilities,
  OutputParser,
  ObservationKind,
  Usage,
} from '../../types/index.ts';

const envelope = z.looseObject({ type: z.string(), subtype: z.string().optional() });
const claudeMessage = z.looseObject({ message: z.looseObject({ content: z.array(z.unknown()) }) });
const toolUse = z.looseObject({
  type: z.literal('tool_use'),
  id: z.string().max(200),
  name: z.string().max(100),
});
const toolResult = z.looseObject({
  type: z.literal('tool_result'),
  tool_use_id: z.string().max(200),
});
const opencodeTool = z.looseObject({
  part: z.looseObject({
    type: z.literal('tool'),
    callID: z.string().max(200),
    tool: z.string().max(100),
    state: z.looseObject({ status: z.enum(['pending', 'running', 'completed', 'error']) }),
  }),
});

const capabilities: ObservationCapabilities = {
  tools: true,
  output: true,
  usage: true,
  compaction: false,
  inference: false,
  network: false,
};

/** Explicit structured envelopes only. Unknown formats never become latency estimates. */
export function withObservations(
  parser: OutputParser,
  source: 'claude' | 'opencode',
): OutputParser {
  let ordinal = 0;
  let pending: AgentObservation[] = [];
  let pendingLoss = 0;
  let reportedUsage: Partial<Usage> | null = null;
  let usageLost = false;
  let invalidFinal = false;
  const emit = (
    kind: ObservationKind,
    boundary: AgentObservation['boundary'],
    span?: number,
    value?: number | null,
  ) => {
    if (kind === 'telemetry_loss') usageLost = true;
    const fact: AgentObservation = {
      v: 1,
      source,
      parser: 1,
      ordinal: ++ordinal,
      kind,
      boundary,
      ...(span !== undefined ? { span } : {}),
      ...(value !== undefined ? { value } : {}),
      ...(kind === 'tool' && source === 'claude' ? { waiting: true } : {}),
    };
    if (pending.length < 128) pending.push(fact);
    else {
      usageLost = true;
      pendingLoss += pendingLoss === 0 ? 2 : 1;
      pending[127] = lossFact(fact, pendingLoss);
    }
  };
  const usageFrom = observedUsage(source, () => emit('telemetry_loss', 'point'));
  const tool = toolObserver(emit);
  return {
    observationCapabilities: { ...capabilities, compaction: source === 'claude' },
    observations: () => {
      const result = pending;
      pending = [];
      pendingLoss = 0;
      return result;
    },
    usage: () => parser.usage(),
    outcome: () => parser.outcome(),
    measuredUsage: () =>
      usageLost || invalidFinal || !usageFrom.complete() ? null : completeUsage(reportedUsage),
    push(line) {
      parser.push(line);
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        return;
      }
      const event = envelope.safeParse(value);
      if (!event.success) return;
      observeTools(source, value, event.data.type, event.data.subtype, tool, emit);
      const usage = usageFrom.read(value);
      if (source === 'claude' && event.data.type === 'result') {
        invalidFinal = usage === undefined;
      }
      // Unrelated output is not fresh proof, even if the tracker retains an old total.
      if (usage === undefined) return;
      // Downstream buffering can lose facts without notifying this parser. Every
      // explicit final is fresh cumulative proof, even when its numbers are equal.
      const refresh = usageLost || (source === 'claude' && event.data.type === 'result');
      usageLost = false;
      reportedUsage = observeUsage(usage, reportedUsage, emit, refresh);
    },
  };
}

function completeUsage(usage: Partial<Usage> | null): Usage | null {
  const { inputTokens, outputTokens } = usage ?? {};
  if (inputTokens === undefined || outputTokens === undefined) return null;
  return Number.isSafeInteger(inputTokens + outputTokens) ? { inputTokens, outputTokens } : null;
}

function toolObserver(
  emit: (kind: ObservationKind, boundary: AgentObservation['boundary'], span?: number) => void,
) {
  let nextSpan = 0;
  const spans = new Map<string, number>();
  return (id: string, boundary: 'begin' | 'end', name?: string) => {
    if (boundary === 'begin') {
      if (spans.has(id)) return;
      if (spans.size >= 64) {
        emit('telemetry_loss', 'point');
        return;
      }
      spans.set(id, ++nextSpan);
      if (['Read', 'read', 'Glob', 'Grep', 'glob', 'grep'].includes(name ?? ''))
        emit('read', 'point');
      if (['Write', 'Edit', 'write', 'edit', 'apply_patch', 'patch'].includes(name ?? ''))
        emit('write', 'point');
    }
    const span = spans.get(id);
    // Missing begin stays unknown: no synthetic boundary based on a tool's output.
    if (span === undefined) {
      emit('telemetry_loss', 'point');
      return;
    }
    emit('tool', boundary, span);
    if (boundary === 'end') spans.delete(id);
  };
}

function observeUsage(
  usage: Partial<Usage> | null,
  previous: Partial<Usage> | null,
  emit: (
    kind: ObservationKind,
    boundary: AgentObservation['boundary'],
    span?: number,
    value?: number | null,
  ) => void,
  refresh: boolean,
): Partial<Usage> | null {
  const current = usage ?? {};
  if (
    current.inputTokens !== previous?.inputTokens ||
    (refresh && current.inputTokens !== undefined)
  )
    emit('input_tokens', 'point', undefined, current.inputTokens ?? null);
  if (
    current.outputTokens !== previous?.outputTokens ||
    (refresh && current.outputTokens !== undefined)
  )
    emit('output_tokens', 'point', undefined, current.outputTokens ?? null);
  return { ...current };
}

function lossFact(fact: AgentObservation, value: number): AgentObservation {
  return {
    v: 1,
    source: fact.source,
    parser: 1,
    ordinal: fact.ordinal,
    kind: 'telemetry_loss',
    boundary: 'point',
    value,
  };
}

function observeTools(
  source: 'claude' | 'opencode',
  value: unknown,
  eventType: string,
  subtype: string | undefined,
  tool: (id: string, boundary: 'begin' | 'end', name?: string) => void,
  emit: (kind: ObservationKind, boundary: AgentObservation['boundary']) => void,
): void {
  if (source === 'claude') {
    const message = claudeMessage.safeParse(value);
    if (message.success && ['assistant', 'user'].includes(eventType)) {
      for (const block of message.data.message.content) {
        const use = toolUse.safeParse(block);
        if (eventType === 'assistant' && use.success) tool(use.data.id, 'begin', use.data.name);
        const result = toolResult.safeParse(block);
        if (eventType === 'user' && result.success) tool(result.data.tool_use_id, 'end');
      }
    }
    if (eventType === 'system' && subtype === 'compact_boundary') emit('compaction', 'point');
  } else if (eventType === 'tool_use') {
    const part = opencodeTool.safeParse(value);
    if (part.success) {
      const p = part.data.part;
      if (p.state.status === 'running') tool(p.callID, 'begin', p.tool);
      if (p.state.status === 'completed' || p.state.status === 'error') tool(p.callID, 'end');
    }
  }
}
