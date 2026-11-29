export type BudgetStage = 'analysis' | 'generation';

/** Cost and tokens are independent provider-enforceable ceilings; never convert between them. */
export interface AgentBudgetRequest {
  id: string;
  stage: BudgetStage;
  attempt: number;
  repository: string;
  fingerprint: string;
  now: number;
  timeoutMs: number;
  upperBound: number;
  upperBoundTokens: number;
  /** The adapter guarantees both upper bounds and the finite timeout. */
  guaranteed: boolean;
  limits: {
    global24h: number;
    project24h: number;
    global24hTokens: number;
    project24hTokens: number;
    globalSlots: number;
    projectSlots: number;
    maxAttempts: number;
    maxTimeoutMs: number;
    perAttempt: number;
    perAttemptTokens: number;
  };
}

export interface AgentBudgetReservation {
  id: string;
  stage: BudgetStage;
  attempt: number;
  repository: string;
  fingerprint: string;
  admittedAt: number;
  timeoutMs: number;
  reserved: number;
  reservedTokens: number | null;
  finishedAt: number | null;
  /** null is unknown, including after a known completion; zero is measured zero. */
  measured: number | null;
  measuredTokens: number | null;
}

export interface AgentBudgetUsage {
  charged: number;
  active: number;
  unknown: number;
  chargedTokens: number;
  unknownTokens: number;
  /** Legacy cost-only calls have an unknowable token reserve, not a zero reserve. */
  unboundedTokens: number;
}
