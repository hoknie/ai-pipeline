import type { ImprovementEntity, ImprovementScope } from './entities.ts';

export type ImprovementMode = 'off' | 'proposals' | 'automatic_probes';
export type ActiveStage =
  | 'observed'
  | 'analyzing'
  | 'hypothesis'
  | 'generating'
  | 'candidate'
  | 'probing'
  | 'evaluated'
  | 'awaiting_decision';
export type ImprovementStage =
  | ActiveStage
  | 'waiting'
  | 'paused'
  | 'insufficient'
  | 'unsafe'
  | 'accepted'
  | 'rejected'
  | 'cancelled'
  | 'stale'
  | 'failed';
export interface ImprovementReason {
  code: string;
  limit?: number;
  used?: number;
  requested?: number;
  scope?: string;
  nextAt?: number;
}
export interface ImprovementState extends ImprovementScope {
  id: string;
  rev: number;
  policyRevision: string;
  stage: ImprovementStage;
  entities: ImprovementEntity[];
  reason?: ImprovementReason;
  suspended?: { from: ActiveStage; reason: ImprovementReason; nextAt?: number };
  evaluation?: { outcome: 'positive' | 'insufficient' | 'unsafe'; comparisonRef: string };
  createdAt: number;
  updatedAt: number;
}
export interface ImprovementIntent {
  id: string;
  kind: 'analysis' | 'generation' | 'probe' | 'decision';
  payload: Record<string, unknown>;
}
export type ImprovementEvent =
  | { type: 'observe'; entity: Extract<ImprovementEntity, { kind: 'problem' }> }
  | { type: 'analyze' }
  | { type: 'hypothesize'; entity: Extract<ImprovementEntity, { kind: 'hypothesis' }> }
  | { type: 'generate' }
  | { type: 'candidate'; entity: Extract<ImprovementEntity, { kind: 'candidate' }> }
  | { type: 'probe'; entity: Extract<ImprovementEntity, { kind: 'experiment' }> }
  | { type: 'evaluate'; outcome: 'positive' | 'insufficient' | 'unsafe'; comparisonRef: string }
  | { type: 'conclude'; outcome: 'insufficient' | 'unsafe' }
  | { type: 'propose'; entity: Extract<ImprovementEntity, { kind: 'proposal' }> }
  | { type: 'decide'; entity: Extract<ImprovementEntity, { kind: 'decision' }> }
  | { type: 'wait' | 'pause'; reason: ImprovementReason; nextAt?: number }
  | { type: 'resume' }
  | { type: 'cancel' | 'stale' | 'fail'; reason: ImprovementReason };
export interface ImprovementCommand extends ImprovementScope {
  id: string;
  eventId: string;
  expectedRevision: number;
  policyRevision: string;
  event: ImprovementEvent;
  intent?: ImprovementIntent;
}
export interface ImprovementHistory {
  eventId: string;
  revision: number;
  at: number;
  event: ImprovementEvent;
  intent?: ImprovementIntent;
}
export interface ImprovementDetail {
  state: ImprovementState;
  history: ImprovementHistory[];
}
export interface ImprovementListQuery {
  repository: string;
  pipeline?: string;
  stage?: ImprovementStage;
  reason?: string;
  sourceRunId?: string;
  updatedFrom?: number;
  updatedTo?: number;
  limit?: number;
  offset?: number;
}
export interface ImprovementPage {
  items: ImprovementState[];
  total: number;
  limit: number;
  offset: number;
}
