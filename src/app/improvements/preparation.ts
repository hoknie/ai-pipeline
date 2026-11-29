import { parseGenerationResponse } from '../../feature/improvements/clients/index.ts';
import type { GenerationPreparationPort } from '../../feature/improvements/ports/index.ts';
import {
  candidateDigest,
  candidateSnapshot,
  materializeImprovementCandidate,
  type ConfigService,
} from '../../feature/swarm-config/services/index.ts';
import {
  applyVariant,
  checkVariant,
  findPipeline,
  stepSpecialist,
} from '../../feature/swarm-config/types/index.ts';
import type { AgentsService } from '../../feature/agents/services/index.ts';
import type { RunsServices } from '../../feature/runs/services/index.ts';
import type { Hypothesis } from '../../feature/improvements/types/index.ts';
import { conflict } from '../../platform/errors/index.ts';
import type { ImprovementAvailability } from '../../feature/swarm-config/types/index.ts';
import { readGenerationSource, prepareGenerationModels } from './generation-source.ts';

export function generationSourceVersions(
  config: ConfigService,
  agents: AgentsService,
  repository: string,
) {
  const source = readGenerationSource({ config, agents }, repository);
  return { harness: candidateDigest(candidateSnapshot(source.sourceVersions)) };
}

export function generationPreparation(
  config: ConfigService,
  agents: AgentsService,
  availability: (repository: string) => ImprovementAvailability,
  runs: Pick<RunsServices, 'states'>,
): GenerationPreparationPort {
  const dependencies = { config, agents };
  return {
    baseline(hypothesis) {
      const source = readGenerationSource(dependencies, hypothesis.repository);
      const variant = sourceVariant(hypothesis, runs);
      const invalid = checkVariant(source.config, hypothesis.pipeline, variant);
      if (invalid) throw conflict('improvements.generation_stale', invalid);
      const config = applyVariant(source.config, hypothesis.pipeline, variant);
      const step = findPipeline(config, hypothesis.pipeline)?.steps.find(
        (step) => step.id === hypothesis.target?.step,
      );
      const specialist = step && stepSpecialist(config, step);
      return {
        snapshot: candidateSnapshot(config),
        version: candidateDigest(candidateSnapshot(source.sourceVersions)),
        context: {
          additionalPrompt: step?.additionalPrompt ?? null,
          specialistPrompt: specialist?.prompt ?? null,
          currentSkills: specialist?.skills ?? [],
          availableSkills: source.skills
            .filter((skill) => skill.runtime === specialist?.runtime)
            .map((skill) => skill.name)
            .sort(),
        },
        materializationData: JSON.stringify({ ...source, variant }),
      };
    },
    async materialize(hypothesis, base, operation) {
      const frozen = JSON.parse(base.materializationData!) as ReturnType<
        typeof readGenerationSource
      > & { variant: string };
      const modelAvailable = await prepareGenerationModels(dependencies, hypothesis.repository);
      const result = materializeImprovementCandidate({
        tree: frozen.tree,
        config: frozen.config,
        skills: frozen.skills,
        pipeline: hypothesis.pipeline,
        variant: frozen.variant,
        step: hypothesis.target!.step,
        operation,
        modelAvailable,
      });
      if (result.baseSnapshot !== base.snapshot)
        throw conflict('improvements.generation_stale', 'Frozen candidate baseline changed');
      return result.resultSnapshot;
    },
    validate: parseGenerationResponse,
    policy(hypothesis) {
      const policy = config.resolveImprovementPolicy(
        hypothesis.repository,
        hypothesis.pipeline,
        availability(hypothesis.repository),
      );
      const reason =
        policy.unavailableReason?.code ??
        (policy.mode !== 'automatic_probes'
          ? 'improvements.generation_mode_denied'
          : !hypothesis.target || !policy.changes.includes(hypothesis.target.changeKind)
            ? 'improvements.generation_change_denied'
            : undefined);
      return {
        revision: policy.revision,
        allowed: !reason,
        ...(reason ? { reason } : {}),
        minRoots: policy.min_roots,
        ...(policy.agent && policy.model
          ? { selection: { agent: policy.agent, provider: policy.provider, model: policy.model } }
          : {}),
      };
    },
  };
}

function sourceVariant(hypothesis: Hypothesis, runs: Pick<RunsServices, 'states'>): string {
  const variants = new Set<string>();
  for (const id of hypothesis.evidenceRootIds ?? []) {
    const source = runs.states.lookup(id)?.run;
    if (
      !source ||
      source.repository !== hypothesis.repository ||
      source.pipeline !== hypothesis.pipeline
    )
      throw conflict('improvements.generation_stale', 'Candidate source run is unavailable');
    variants.add(source.variant);
  }
  if (variants.size !== 1)
    throw conflict('improvements.generation_stale', 'Candidate source variants are ambiguous');
  return [...variants][0]!;
}
