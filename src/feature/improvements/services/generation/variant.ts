import { createHash } from 'node:crypto';
import { invalid } from '../../../../platform/errors/index.ts';
import { applyVariant, type ResolvedConfig, type Step } from '../../../swarm-config/types/index.ts';
import type { Candidate } from '../../types/entities.ts';
import { canonical } from '../../types/canonical.ts';

function requireValue(condition: unknown, message: string): asserts condition {
  if (!condition) throw invalid('improvements.candidate', message);
}

/** Verify representation metadata before normalizing it away for effective comparison. */
export function verifyCandidateVariant(
  base: ResolvedConfig,
  result: ResolvedConfig,
  { target, operation }: NonNullable<Candidate['provenance']>,
  expectedStep: Step,
): void {
  const before = base.pipelines.find((p) => p.id === target.pipeline)!;
  const after = result.pipelines.find((p) => p.id === target.pipeline)!;
  const added =
    after.variants?.filter((v) => !before.variants?.some((old) => old.id === v.id)) ?? [];
  requireValue(added.length === 1, 'Candidate requires exactly one generated variant');
  const generated = added[0]!;
  const selections = [
    { id: 'default', name: null, split: null, steps: {}, skip: [] },
    ...(before.variants ?? []),
  ];
  requireValue(
    selections.some((selection) => {
      if (canonical(applyVariant(base, target.pipeline, selection.id)) !== canonical(base))
        return false;
      const identity = createHash('sha256')
        .update(canonical([target.pipeline, target.step, selection.id, operation]))
        .digest('hex')
        .slice(0, 20);
      const expected = structuredClone(selection);
      expected.id = `candidate-${identity}`;
      expected.steps[target.step] = {
        ...expected.steps[target.step],
        ...(operation.kind === 'additional_prompt'
          ? { additionalPrompt: expectedStep.additionalPrompt! }
          : { specialist: expectedStep.specialist }),
      };
      return canonical(expected) === canonical(generated);
    }),
    'Candidate generated variant changes outside its operation',
  );
  requireValue(
    canonical(after.variants?.filter((v) => v.id !== generated.id)) ===
      canonical(before.variants ?? []),
    'Candidate changes existing variants',
  );
  requireValue(
    canonical(applyVariant(result, target.pipeline, generated.id)) === canonical(result),
    'Candidate variant replay changes the effective result',
  );
}
