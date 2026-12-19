import type {
  AgentObservation,
  ObservationCapabilities,
  ObservationKind,
} from '../../../agents/types/index.ts';

export interface ProgressObservations {
  v: 1;
  /** Daemon-only stamp, rejected by the external request schema. */
  enqueued?: { epoch: string; at: number };
}
export interface ObservationStamp {
  epoch: string;
  /** Monotonic daemon reception time, NOT model event time. */
  at: number | null;
  fact: AgentObservation;
}
export interface ObservationInterval {
  epoch: string;
  kind: ObservationKind | 'wait';
  start: number;
  end: number;
  /** Union contributors; older aggregates did not retain provenance. */
  sources?: AgentObservation['source'][];
}
export interface ObservationSourceCoverage {
  parser: 1;
  coverage: 'observed' | 'partial';
  gaps: number;
  dropped: number;
  missingOrdinals: { epoch: string; first: number; last: number }[];
  omittedRanges: number;
}
export interface AttemptObservations {
  /** Effective launch identity, recorded only on physical process begin of a bounded repair. */
  launchedAssignment?: { provider: string | null; model: string | null };
  v: 1;
  epoch: string;
  watermark: Partial<Record<AgentObservation['source'], number>>;
  retiredEpochs: string[];
  lastAt: number | null;
  coverage: 'observed' | 'partial';
  capabilities: ObservationCapabilities | null;
  gaps: number;
  dropped: number;
  sources?: Partial<Record<AgentObservation['source'], ObservationSourceCoverage>>;
  canonicalAckAccounted?: boolean;
  intervalStorageFull?: boolean;
  repeatedReceipts: number[];
  events: {
    epoch: string;
    at: number | null;
    kind: ObservationKind;
    boundary: AgentObservation['boundary'];
    source?: AgentObservation['source'];
    parser?: 1;
  }[];
  open: {
    key: string;
    kind: ObservationKind;
    at: number;
    waiting: boolean;
    source?: AgentObservation['source'];
  }[];
  intervals: ObservationInterval[];
  durations: Partial<Record<ObservationKind | 'wait', number>>;
  activity: Partial<Record<ObservationKind, number>>;
  progress: { kind: 'handoff' | 'receipt' | 'check_changed' | 'finding_closed'; ref: string }[];
}

export interface ObservationsView {
  managed?: import('./managed.ts').ManagedStepView;
  escalation?: {
    reason: string;
    requestedModel: string | null;
    requestedProvider: string | null;
    actualModel: string | null;
    actualProvider: string | null;
    budgetDelta: { attempts: number; tokens: number | null; timeMs: number | null };
  };
  decision?: import('./stored-decision.ts').StoredProgressDecision;
  v: 1;
  runId: string;
  group: string;
  attempt: number | null;
  status: 'off' | 'empty' | 'observed';
  observations: AttemptObservations | null;
  unknownFields: string[];
  references: {
    ref: string;
    record: 'available' | 'unavailable';
    log: 'available' | 'unavailable' | 'unknown' | 'not_applicable';
    logRef?: string;
  }[];
}
