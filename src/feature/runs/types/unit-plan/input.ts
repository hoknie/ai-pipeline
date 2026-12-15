import type { Run } from '../run.ts';
import type { Group } from '../group.ts';
import { planSourceRef } from './model.ts';
import { groupPipeline } from '../../../swarm-config/types/index.ts';
import { runPipeline } from '../run.ts';

/** Canonical source addresses are supplied by the daemon, never invented by a model. */
export function unitPlanInput(run: Run, group: Group): string {
  if (!run.unitPlan) return '';
  const plan = group.unitPlan;
  const unit = plan?.revision.units[plan.cursor];
  const pipeline = groupPipeline(run.config, runPipeline(run));
  const reviewStep = pipeline.steps.find((step) => step.onReject?.goto === run.unitPlan!.stepId);
  const frozen = reviewStep && run.verificationPolicy?.pipelines[pipeline.id]?.[reviewStep.id];
  return (
    '\n\nExecutable unit plan (explicit snapshot opt-in):\n' +
    JSON.stringify({
      policy: run.unitPlan,
      targetCheckIds:
        frozen?.policy.checks
          .filter((check) => check.scope === 'target')
          .map((check) => check.id) ?? [],
      finalCheckIds:
        frozen?.policy.checks
          .filter(
            (check) => check.scope === 'final' && frozen.requiredChecks.includes(check.command),
          )
          .map((check) => check.id) ?? [],
      sourceRef: planSourceRef(run.id, group.slug),
      requirementRefs: [planSourceRef(run.id, group.slug)],
      parentRevision: plan?.revision.revision ?? null,
      revision: plan?.revision ?? null,
      activeUnit: unit ?? null,
      status: plan?.units[plan.cursor]?.status ?? 'waiting',
    }) +
    '\nOnly the active unit may be implemented. Report done with its mandatory target receipt IDs; it accepts a unit, never the entire step. The daemon runs final checks after the final handoff. Strategy slices and markdown are advisory. Review still decides semantic sufficiency.'
  );
}
