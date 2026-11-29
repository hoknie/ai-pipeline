import type { ConfigService } from '../../feature/swarm-config/services/index.ts';
import type { ProbeAdmissionPolicy } from '../../feature/runs/types/index.ts';

/** Additional configured ceilings narrow B.3; missing automation consent never blocks manual probes. */
export function probeAdmissionPolicy(
  config: ConfigService,
  repository: string | null,
): ProbeAdmissionPolicy {
  const global = config.improvementSettings({ level: 'global' });
  const project =
    repository === null ? null : config.improvementSettings({ level: 'project', repository });
  if (global.reason?.code === 'invalid_policy' || project?.reason?.code === 'invalid_policy') {
    return { globalWindowRuns: 0, projectWindowRuns: 0, rootRuns: 0, planRuns: 0 };
  }
  const g = global.raw.probes;
  const p = project?.raw.probes;
  return {
    globalWindowRuns: Math.min(24, g?.per_window ?? 24),
    projectWindowRuns: Math.min(24, g?.per_window ?? 24, p?.per_window ?? 24),
    rootRuns: Math.min(12, g?.per_root ?? 12, p?.per_root ?? 12),
    planRuns: Math.min(12, g?.per_experiment ?? 12, p?.per_experiment ?? 12),
    ...(g?.concurrency === undefined ? {} : { globalConcurrency: g.concurrency }),
    ...(p?.concurrency === undefined
      ? {}
      : { projectConcurrency: Math.min(g?.concurrency ?? Infinity, p.concurrency) }),
  };
}
