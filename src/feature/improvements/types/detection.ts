import { canonical } from './canonical.ts';

export type TerminalOrigin =
  'ordinary' | 'probe' | 'research' | 'repair' | 'experiment' | 'unknown';
export type TerminalReason =
  'review_return' | 'rejection' | 'apply_conflict' | 'attempt_limit' | 'infrastructure' | 'unknown';
export interface TerminalFact {
  id: string;
  rootId: string;
  repository: string;
  pipeline: string;
  step: string;
  origin: TerminalOrigin;
  reason: TerminalReason;
  at: number;
  evidenceRef: string;
  normalizationVersion?: number;
}
/** Cursor is a source commit sequence, never an event timestamp. */
export interface TerminalPage {
  stream: string;
  watermark: number;
  facts: TerminalFact[];
}
export interface DetectionPolicy {
  repository: string;
  pipeline?: string;
  windowMs: number;
  threshold: number;
  cooldownMs: number;
  periodMs?: number;
}
export type DetectionReason =
  'eligible' | 'insufficient_roots' | 'input_limit' | 'cooldown' | 'no_new_roots' | 'rejected';
export interface DetectedPattern {
  patternKey: string;
  repository: string;
  pipeline: string;
  step: string;
  reason: TerminalReason;
  facts: TerminalFact[];
  sourceRootIds: string[];
  newRootIds: string[];
  threshold: number;
  status: DetectionReason;
  cooldownUntil: number;
}
export interface DetectionClaim {
  id: string;
  patternKey: string;
  at: number;
  cooldownUntil: number;
  snapshot: DetectedPattern;
  /** Re-admission after rejection requires a fresh threshold excluding these roots. */
  rejectionExcludedRoots?: string[];
  status: 'claimed' | 'sent' | 'completed' | 'failed' | 'rejected';
  reason?: string;
  result?: unknown;
}
export interface PatternMemory {
  patternKey: string;
  cooldownUntil: number;
  usedRoots: string[];
  rejectedRoots: string[];
  rejected: boolean;
  generation: number;
}
export function patternKey(fact: TerminalFact): string {
  return canonical([
    fact.normalizationVersion ?? 1,
    fact.repository,
    fact.pipeline,
    fact.step,
    fact.reason,
  ]);
}
export function selectPattern(
  facts: TerminalFact[],
  memory: PatternMemory,
  policy: DetectionPolicy,
  now: number,
): DetectedPattern {
  const first = facts[0]!;
  const sourceRootIds = [...new Set(facts.map((fact) => fact.rootId))].sort();
  const newRootIds = sourceRootIds.filter((root) => !memory.usedRoots.includes(root));
  const freshRejected = sourceRootIds.filter((root) => !memory.rejectedRoots.includes(root));
  const status: DetectionReason =
    policy.threshold > 100
      ? 'input_limit'
      : sourceRootIds.length < policy.threshold
        ? 'insufficient_roots'
        : memory.cooldownUntil > now
          ? 'cooldown'
          : memory.rejected && freshRejected.length < policy.threshold
            ? 'rejected'
            : !newRootIds.length
              ? 'no_new_roots'
              : 'eligible';
  return {
    patternKey: memory.patternKey,
    repository: first.repository,
    pipeline: first.pipeline,
    step: first.step,
    reason: first.reason,
    facts,
    sourceRootIds,
    newRootIds,
    threshold: policy.threshold,
    status,
    cooldownUntil: memory.cooldownUntil,
  };
}
