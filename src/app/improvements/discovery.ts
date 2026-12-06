import type { ImprovementsServices } from '../../feature/improvements/services/index.ts';
import type { ConfigService } from '../../feature/swarm-config/services/index.ts';
import type { RegistryService } from '../../feature/repos/services/index.ts';
import type { RunsServices } from '../../feature/runs/services/index.ts';
import type { ImprovementAvailability } from '../../feature/swarm-config/types/index.ts';
import { createHistoryPort } from './history.ts';

/** Reconcile mutable snapshots: a delivery can be recorded long after task completion. */
export function improvementDiscovery(deps: {
  services: () => Pick<ImprovementsServices, 'analysis' | 'detection' | 'hypotheses' | 'handoff'> &
    Partial<Pick<ImprovementsServices, 'generation' | 'probes'>>;
  config: ConfigService;
  registry: RegistryService;
  runs: RunsServices;
  now: () => number;
  availability: (repository: string) => Promise<ImprovementAvailability>;
  log?: (message: string) => void;
}) {
  const history = createHistoryPort(deps.runs);
  return {
    async scan(signal: AbortSignal) {
      const services = deps.services();
      services.analysis.recover();
      for (const entry of deps.registry.entries()) {
        if (signal.aborted) break;
        try {
          const loaded = deps.config.load(entry.path);
          // Pending generation/probe plans need a fresh availability cache even when the
          // evidence watermark says there is no new analysis to perform this pass.
          const availability = await deps.availability(entry.path);
          for (const pipeline of loaded.pipelines) {
            // Evidence consent is independent of paid model/budget admission.
            const policy = deps.config.resolveImprovementDetectionPolicy(entry.path, pipeline.id);
            if (policy.mode === 'off') continue;
            const stream = `reconcile:${entry.path}:${pipeline.id}`;
            const last = services.detection.watermark(stream) ?? 0;
            const now = deps.now();
            if (last && now - last < policy.analysis_period * 1000) continue;
            const facts = await history.read({
              repository: entry.path,
              pipeline: pipeline.id,
              since: now - policy.history_window * 1000,
              until: now,
            });
            if (signal.aborted) break;
            // This is a reconciliation generation, not the timestamp/order of any source fact.
            services.detection.recordTerminal({
              stream,
              watermark: Math.max(last + 1, Math.floor(now)),
              facts,
            });
            const effective = deps.config.resolveImprovementPolicy(
              entry.path,
              pipeline.id,
              availability,
            );
            await services.hypotheses.scan(
              {
                repository: entry.path,
                pipeline: pipeline.id,
                policy: { ...effective, mode: policy.mode },
                targets: pipeline.steps.flatMap((step) =>
                  effective.changes.map((changeKind) => ({
                    pipeline: pipeline.id,
                    step: step.id,
                    changeKind,
                  })),
                ),
              },
              signal,
            );
          }
        } catch (error) {
          deps.log?.(
            `improvements: ${entry.path}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      if (!signal.aborted) services.handoff.dispatch();
      if (!signal.aborted) await services.generation?.dispatch(signal);
      // The automatic probes look at the pending intentions after the generation pass.
      if (!signal.aborted) await services.probes?.dispatch(signal);
      if (!signal.aborted && services.probes) {
        // Refreshing availability must also wake already-created members held by the
        // scheduler. Advancing the experiment alone cannot issue an existing queued pair.
        await deps.runs.engine.serial(async () => {
          if (signal.aborted) return;
          await deps.runs.probes.advance();
          if (!signal.aborted) await deps.runs.engine.schedule();
        });
      }
    },
  };
}
