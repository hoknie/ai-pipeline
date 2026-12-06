import {
  candidateSnapshot,
  materializeImprovementCandidate,
  resolveImprovementTree,
} from '../../../swarm-config/services/index.ts';
import {
  applyVariant,
  findPipeline,
  type ImprovementCandidateInput,
} from '../../../swarm-config/types/index.ts';
import { conflict } from '../../../../platform/errors/index.ts';

/** Project the verified operation, not a model-authored patch, into a managed source. */
export function projectImprovementApproval(input: ImprovementCandidateInput) {
  const tested = materializeImprovementCandidate(input);
  const tree = structuredClone(tested.tree) as Record<string, any>;
  const pipeline = tree.swarm.pipelines[input.pipeline];
  const override = pipeline.variants[tested.variant].steps[input.step];
  delete pipeline.variants[tested.variant];
  const selected = input.variant ?? 'default';
  if (selected === 'default') {
    const step = pipeline.steps.find((step: { id: string }) => step.id === input.step);
    if (!step) throw conflict('improvements.projection_invalid', 'Approved step is missing');
    Object.assign(step, override);
  } else {
    pipeline.variants[selected].steps ??= {};
    pipeline.variants[selected].steps[input.step] ??= {};
    Object.assign(pipeline.variants[selected].steps[input.step], override);
  }
  const source =
    input.config ?? resolveImprovementTree(input.tree, JSON.parse(tested.baseSnapshot));
  const config = resolveImprovementTree(tree, source);
  const testedConfig = JSON.parse(tested.resultSnapshot);
  for (const specialist of config.specialists) {
    const saved = testedConfig.specialists.find(
      (entry: { slug: string }) => entry.slug === specialist.slug,
    );
    if (saved) specialist.level = saved.level;
  }
  const effective = structuredClone(applyVariant(config, input.pipeline, selected));
  const expected = JSON.parse(tested.resultSnapshot);
  // The probe-only variant is not a change to the operational variant catalogue.
  for (const view of [expected, effective]) {
    const target = findPipeline(view, input.pipeline)!;
    target.variants = source.pipelines.find((p) => p.id === input.pipeline)!.variants;
  }
  if (candidateSnapshot(effective) !== candidateSnapshot(expected))
    throw conflict(
      'improvements.projection_invalid',
      'Approved fields differ from the tested candidate',
    );
  return { ...tested, tree, config };
}
