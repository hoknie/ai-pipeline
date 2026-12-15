/** Advisory result. Only admission may spend a budget or change the route. */
export interface ImplementationProgressDecision {
  id: string;
  class: 'progress' | 'unknown' | 'infra' | 'repeated-error';
  reason: string;
  refs: string[];
  action: 'continue' | 'diagnose' | 'normal_failure_path' | 'recovery';
}
