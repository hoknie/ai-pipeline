/** Facts contain no tool arguments, output, paths or runtime-owned identifiers. */
export type ObservationKind =
  | 'queue'
  | 'prepare'
  | 'process'
  | 'tool'
  | 'check'
  | 'inference'
  | 'network'
  | 'output'
  | 'stop'
  | 'read'
  | 'write'
  | 'compaction'
  | 'context_full'
  | 'context_delta'
  | 'input_tokens'
  | 'output_tokens'
  | 'diff_bytes'
  | 'repeated_check'
  | 'telemetry_loss';

export interface AgentObservation {
  v: 1;
  source: 'daemon' | 'claude' | 'opencode';
  parser: 1;
  ordinal: number;
  kind: ObservationKind;
  boundary: 'begin' | 'end' | 'point';
  /** Adapter-local numeric identity, never the raw runtime tool id. */
  span?: number;
  /** null explicitly invalidates a previously known cumulative token counter. */
  value?: number | null;
  /** Whether a tool/check span is known to block the agent. */
  waiting?: boolean;
}

export interface ObservationCapabilities {
  tools: boolean;
  output: boolean;
  usage: boolean;
  compaction: boolean;
  inference: boolean;
  network: boolean;
}

/** Ports may be implemented by an unfamiliar runtime. Retain only the fixed vocabulary. */
export function validAgentObservation(fact: AgentObservation): boolean {
  return (
    typeof fact === 'object' &&
    fact !== null &&
    fact.v === 1 &&
    fact.parser === 1 &&
    ['daemon', 'claude', 'opencode'].includes(fact.source) &&
    ['begin', 'end', 'point'].includes(fact.boundary) &&
    Number.isSafeInteger(fact.ordinal) &&
    fact.ordinal > 0 &&
    (fact.span === undefined || (Number.isSafeInteger(fact.span) && fact.span >= 0)) &&
    (fact.value === undefined ||
      fact.value === null ||
      (Number.isSafeInteger(fact.value) && fact.value >= 0)) &&
    (fact.waiting === undefined || typeof fact.waiting === 'boolean') &&
    compatibleObservation(fact)
  );
}

function compatibleObservation(fact: AgentObservation): boolean {
  const daemonKinds: ObservationKind[] = [
    'queue',
    'prepare',
    'process',
    'check',
    'output',
    'stop',
    'context_full',
    'context_delta',
    'diff_bytes',
    'telemetry_loss',
  ];
  const adapterKinds: ObservationKind[] = [
    'tool',
    'inference',
    'network',
    'output',
    'read',
    'write',
    'input_tokens',
    'output_tokens',
    'telemetry_loss',
  ];
  // Repetition is derived from canonical verification receipts, never adapter claims.
  if (fact.source === 'daemon') {
    if (!daemonKinds.includes(fact.kind)) return false;
  } else if (
    !adapterKinds.includes(fact.kind) &&
    !(fact.source === 'claude' && fact.kind === 'compaction')
  )
    return false;
  const interval = [
    'queue',
    'prepare',
    'process',
    'tool',
    'check',
    'inference',
    'network',
  ].includes(fact.kind);
  if (interval !== (fact.boundary !== 'point')) return false;
  if (fact.waiting !== undefined && !['tool', 'check'].includes(fact.kind)) return false;
  if (fact.span !== undefined && !interval) return false;
  if (['tool', 'check'].includes(fact.kind) && fact.span === undefined) return false;
  const counter = ['input_tokens', 'output_tokens', 'diff_bytes'].includes(fact.kind);
  if (counter && fact.value === undefined) return false;
  if (fact.value === null) return ['input_tokens', 'output_tokens'].includes(fact.kind);
  return fact.value === undefined || counter || fact.kind === 'telemetry_loss';
}
