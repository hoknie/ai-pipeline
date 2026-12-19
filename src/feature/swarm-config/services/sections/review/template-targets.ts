import { templateProblem } from '../../../types/managed/implementation.ts';
import type { ResolvedConfig } from '../../../types/settings.ts';
import { applyVariant } from '../../../types/variants/apply.ts';
import { addError, type ValidateContext } from '../../validate-context.ts';

/** Validate each effective local template; delegated pipelines use their target's editor. */
export function checkTemplateTargets(ctx: ValidateContext, config: ResolvedConfig) {
  for (const pipeline of config.pipelines) {
    if (pipeline.split?.pipeline) continue;
    for (const variant of [null, ...(pipeline.variants ?? [])]) {
      const applied = variant ? applyVariant(config, pipeline.id, variant.id) : config;
      const base = applied.pipelines.find((candidate) => candidate.id === pipeline.id)!;
      const effective = {
        ...base,
        steps: base.steps.filter((step) => !variant?.skip.includes(step.id)),
      };
      const enabled = effective.steps.filter((step) => step.managedImplementation);
      for (const step of enabled) {
        const index = base.steps.indexOf(step);
        const path = `swarm.pipelines.${pipeline.id}.${variant ? `variants.${variant.id}.steps.${step.id}` : `steps[${index}]`}.managed_implementation`;
        const template = step.managedImplementation;
        if (!template) continue;
        if (enabled.length > 1)
          addError(ctx, path, 'only one managed implementation step may be enabled');
        const issue = templateProblem(applied, effective, step, template);
        if (issue) addError(ctx, issue.field ? `${path}.${issue.field}` : path, issue.message);
      }
    }
  }
}
