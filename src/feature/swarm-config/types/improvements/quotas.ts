export interface ImprovementQuota {
  stage: 'analysis' | 'generation' | 'probes';
  scope: 'global' | 'project';
  unit: 'cost' | 'tokens' | 'slots' | 'runs';
  window: '24h' | 'active';
  limit: number;
  reserved: number | null;
  measured: number | null;
  remaining: number | null;
  nextAt: number | null;
  reason: string | null;
}
