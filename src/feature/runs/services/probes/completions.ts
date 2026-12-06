import type { ProbeExperiment, ProbeStates } from '../../types/index.ts';
import { completedProbes } from './completed.ts';
import type { RunProbesDependencies } from './service.ts';

/** Only unsettled admissions: historical files and runs are read once by the restore. */
export class ProbeCompletions {
  private readonly experiments = new Map<string, ProbeExperiment>();
  private readonly runs = new Set<string>();

  reserve(id: string): void {
    this.runs.add(id);
  }

  experiment(experiment: ProbeExperiment): void {
    this.experiments.set(experiment.id, experiment);
    this.runs.delete(experiment.id);
    for (const run of experiment.runs) this.runs.delete(run.runId);
  }

  completed(states: ProbeStates): string[] {
    return completedProbes(
      states,
      [...this.experiments.values()],
      [...this.runs].map((id) => ({ id })),
    );
  }

  forget(id: string): void {
    this.experiments.delete(id);
    this.runs.delete(id);
  }

  release(dependencies: RunProbesDependencies): void {
    for (const id of this.completed(dependencies.states)) {
      dependencies.admissions.repository.complete(id);
      this.forget(id);
    }
  }
}
