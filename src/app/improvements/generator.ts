import { BoundedClaudeGeneratorClient } from '../../feature/improvements/clients/index.ts';
import type { AgentsService } from '../../feature/agents/services/index.ts';
import type { ConfigService } from '../../feature/swarm-config/services/index.ts';
import type { GeneratorPort } from '../../feature/improvements/ports/index.ts';
import type { ImprovementAvailability } from '../../feature/swarm-config/types/index.ts';
import { generationPreparation, generationSourceVersions } from './preparation.ts';
import type { ApplicationContext } from '../application.ts';
import type { createLower } from '../services/lower.ts';
import type { RunsServices } from '../../feature/runs/services/index.ts';
import type { DaemonServices } from '../../presentation/ipc/services.ts';
import type { createImprovementAvailability } from './availability.ts';
import { improvementAnalyzer } from './analyzer.ts';
import { improvementDiscovery } from './discovery.ts';
import { improvementProbeExperiments } from './automation/probe-experiments.ts';
import { improvementProbePlan } from './automation/probe-plan.ts';
import { readGenerationSource } from './generation-source.ts';
import { findExecutable } from '../../platform/process/index.ts';
import type { ImprovementAdmissionPort } from '../../feature/improvements/ports/index.ts';

export function improvementExecution(
  context: ApplicationContext,
  lower: Pick<ReturnType<typeof createLower>, 'config' | 'agents' | 'registry'>,
  runs: RunsServices,
  availability: ReturnType<typeof createImprovementAvailability>,
  services: () => DaemonServices['improvements'],
  admission: ImprovementAdmissionPort,
) {
  const log = context.options.log ?? ((message: string) => console.error(`[aip] ${message}`));
  return {
    analyzer:
      context.options.improvementAnalyzer ?? improvementAnalyzer(lower.config, lower.agents),
    ...improvementGeneration(
      lower.config,
      lower.agents,
      availability.cached,
      runs,
      context.options.improvementGenerator,
    ),
    plan: improvementProbePlan(
      runs,
      (repository) => readGenerationSource(lower, repository),
      (run, id) => {
        const read = context.ports.attachments.port.read;
        if (!read) throw new Error('attachment bytes cannot be verified');
        return read(run, id);
      },
    ),
    experiments: improvementProbeExperiments(runs),
    admission,
    discovery: improvementDiscovery({
      services,
      config: lower.config,
      registry: lower.registry,
      runs,
      now: context.now,
      availability: availability.read,
      log,
    }),
    log,
  };
}

export function improvementGeneration(
  config: ConfigService,
  agents: AgentsService,
  availability: (repository: string) => ImprovementAvailability,
  runs: Pick<RunsServices, 'states'>,
  generator?: GeneratorPort,
) {
  return {
    generator: generator ?? improvementGenerator(config, agents),
    preparation: generationPreparation(config, agents, availability, runs),
    sourceVersions: ({ repository }: { repository: string; pipeline: string }) =>
      generationSourceVersions(config, agents, repository),
  };
}

/** No arbitrary provider or runtime argument inherits the native bounded contract. */
export function improvementGenerator(config: ConfigService, agents: AgentsService) {
  // Resolve only against the daemon's trusted environment, never a project's PATH.
  const command = findExecutable('claude', agents.environment.PATH);
  return new BoundedClaudeGeneratorClient((input) => {
    const settings = config.load(input.repository).runtimes;
    const runtime = settings.claude;
    // Project environment is not part of the reviewed native CLI contract. Even
    // --version can execute injected code through loader/interpreter variables.
    const environment = agents.environment;
    if (
      !agents.isEnabled('claude', settings) ||
      agents.environment.AIP_CLAUDE_BIN ||
      runtime.command !== 'claude' ||
      !command ||
      Object.entries(runtime.env).some(
        ([key, value]) => key !== 'PATH' || value !== environment.PATH,
      ) ||
      runtime.args.length ||
      environment.ANTHROPIC_BASE_URL ||
      environment.ANTHROPIC_CUSTOM_HEADERS ||
      environment.CLAUDE_CODE_USE_BEDROCK ||
      environment.CLAUDE_CODE_USE_VERTEX ||
      environment.CLAUDE_CODE_USE_FOUNDRY
    )
      return null;
    return { command, environment: { ...environment } };
  });
}
