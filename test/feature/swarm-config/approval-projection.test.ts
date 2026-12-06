import { describe, expect, it } from 'vitest';
import { projectImprovementApproval } from '../../../src/feature/swarm-edit/services/index.ts';
import { candidateDigest, parseYaml } from '../../../src/feature/swarm-config/services/index.ts';
import { applyVariant, stepSpecialist } from '../../../src/feature/swarm-config/types/index.ts';

const yaml = `# untouched user comment
swarm:
  specialists:
    shared: { name: Shared, model: sonnet, skills: [tests] }
  pipelines:
    task:
      steps:
        - { id: code, specialist: shared }
        - { id: review, specialist: shared, additional_prompt: Inspect tests }
      variants:
        strong:
          steps:
            review: { model: opus, additional_prompt: Inspect edge cases }
`;

describe('managed approval projection', () => {
  it.each(['default', 'strong'])('projects both operation kinds narrowly over %s', (variant) => {
    for (const operation of [
      { kind: 'additional_prompt', text: 'Inspect boundary conditions' } as const,
      { kind: 'skill_reference', skill: 'edges' } as const,
    ]) {
      const tree = parseYaml(yaml, 'fixture');
      const original = structuredClone(tree);
      const projected = projectImprovementApproval({
        tree,
        pipeline: 'task',
        step: 'review',
        variant,
        operation,
        skills: ['tests', 'edges'].map((name) => ({
          name,
          runtime: 'claude',
          path: `/skills/${name}`,
          content: name,
          digest: candidateDigest(name),
        })),
        modelAvailable: () => true,
      });
      expect(tree).toEqual(original);
      expect(yaml).toContain('# untouched user comment');
      const effective = applyVariant(projected.config, 'task', variant);
      const pipeline = effective.pipelines.find((p) => p.id === 'task')!;
      expect(pipeline.variants?.map((v) => v.id)).toEqual(['strong']);
      const code = pipeline.steps[0]!;
      const review = pipeline.steps[1]!;
      expect(code.specialist).toBe('shared');
      expect(stepSpecialist(effective, code)!.skills).toEqual(['tests']);
      expect(stepSpecialist(effective, review)!.model).toBe(
        variant === 'strong' ? 'opus' : 'sonnet',
      );
      if (operation.kind === 'skill_reference') {
        expect(stepSpecialist(effective, review)!.skills).toEqual(['tests', 'edges']);
      } else expect(review.additionalPrompt).toContain('Inspect boundary conditions');
    }
  });

  it('rejects extra fields and unavailable references without mutating the source', () => {
    const tree = parseYaml(yaml, 'fixture');
    const original = structuredClone(tree);
    for (const operation of [
      { kind: 'additional_prompt', text: 'Inspect boundaries', permissions: 'full' },
      { kind: 'skill_reference', skill: 'missing' },
    ])
      expect(() =>
        projectImprovementApproval({
          tree,
          pipeline: 'task',
          step: 'review',
          operation: operation as never,
          skills: [],
          modelAvailable: () => true,
        }),
      ).toThrow();
    expect(tree).toEqual(original);
  });
});
