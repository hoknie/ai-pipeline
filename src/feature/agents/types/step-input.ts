export const VERDICTS = ['done', 'rejected', 'needs_human'] as const;

export type Verdict = (typeof VERDICTS)[number];

export interface PreviousStep {
  stepId: string;
  specialist: string;
  verdict: Verdict;
  summary: string;
}

export interface HumanDecision {
  stepId: string;
  question: string;
  answer: string;
  /** Who answered: a person, the autopilot of the queue or an observer. */
  by: 'human' | 'autopilot' | 'observer';
  /** Number of the attempt that asked the question. */
  attemptSeq?: number;
  /** Explicit decision on a managed implementation handoff, not inferred from comments. */
  reviewOutcome?: 'approve' | 'changes';
}

export interface HumanMessage {
  text: string;
  /** When the daemon accepted the message (ms). */
  at: number;
}

/** A file the person attached to the task. */
export interface InputAttachment {
  fileName: string;
  size: number;
  mediaType: string;
}

/** A project of a service registry as the message of a step names it. */
export interface RegistryProjectRef {
  path: string;
  /** The name of the MCP server of the specialist that goes to the registry. */
  server: string;
}

export interface StepInput {
  /** Derived at spawn. Kept out of persisted prompts and conversation history fingerprints. */
  workerCheckGuidance?: string;
  /** Bounded launch data. Never part of a verification receipt or instructions. */
  checkObservations?: string[];
  singleUnit?: {
    runId: string;
    groupId: string;
    stepId: string;
    unitId: string;
    planRevision: string;
    unitRevision: string;
    inputRev: string;
    attemptSeq: number;
    generation: number | null;
    admissionId: string;
  };
  continuationEnvelope?: import('./review/continuation.ts').ContinuationEnvelope;
  /** Loaded for launch from artifact storage; advisory, never a verdict or an accepted decision. */
  checkpoint?: { seq: number; text: string; specialist?: string; at?: number; ageMs?: number };
  review?: ReviewAssignment;
  /** A proven exact continuation; absent for a new or unknown CLI history. */
  continuation?: { generation: number; afterSeq: number; strategyChanged: boolean };
  /** Position of accepted decisions delivered to this generation, without truncating history. */
  decisionCount?: number;
  /** Written only after a successful exact CLI exit acknowledges this input; persisted with it. */
  decisionDelivery?: { generation: number; count: number };
  prompt: string;
  groupTitle: string;
  stepId: string;
  specialistName: string;
  skills: string[];
  previous: PreviousStep[];
  feedback: string | null;
  humanAnswer: string | null;
  decisions: HumanDecision[];
  /** A message the human sent to the specialist while the previous attempt ran. */
  message?: HumanMessage | null;
  /** The step was resumed by the answer to a human review: its `done` goes on without a new review. */
  reviewed?: boolean;
  /** The step stops for a human review after `done`. */
  humanReview?: boolean;
  /**
   * The project of the service registry the project of the run is linked to, and the MCP server of
   * the specialist that goes to that registry; absent without a link or without such a server.
   */
  registryProject?: RegistryProjectRef;
  /** Files attached to the task; absent when there are none. */
  attachments?: InputAttachment[];
}
import type { ReviewAssignment } from './review/protocol.ts';
