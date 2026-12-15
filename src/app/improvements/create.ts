import type { Database } from '../../platform/sqlite/index.ts';
import {
  createImprovementsServices,
  PolicyBudgetService,
} from '../../feature/improvements/services/index.ts';
import type {
  AnalysisInput,
  ImprovementCommand,
  PolicyBudgetRequest,
} from '../../feature/improvements/types/index.ts';
import type { ConfigService } from '../../feature/swarm-config/services/index.ts';
import type { ImprovementAvailability } from '../../feature/swarm-config/types/index.ts';
import type {
  AnalyzerPort,
  ImprovementAdmissionPort,
  ImprovementDiscoveryPort,
  ImprovementProbeExperimentsPort,
  ImprovementProbePlanPort,
  ImprovementDecisionEditorPort,
  ImprovementDecisionComparisonPort,
  ImprovementDecisionAuthorizationPort,
} from '../../feature/improvements/ports/index.ts';
import { statePolicy } from './state-policy.ts';
import { responseValidation } from './response-validation.ts';
import type {
  GeneratorPort,
  GenerationPreparationPort,
} from '../../feature/improvements/ports/index.ts';
import type { Hypothesis } from '../../feature/improvements/types/index.ts';

function targetAvailable(config: ConfigService, hypothesis: Hypothesis) {
  return Boolean(
    hypothesis.target &&
    config
      .load(hypothesis.repository)
      .pipelines.find((pipeline) => pipeline.id === hypothesis.target?.pipeline)
      ?.steps.some((step) => step.id === hypothesis.target?.step),
  );
}

function admissionCondition(
  config: ConfigService,
  availability: (repository: string) => ImprovementAvailability,
) {
  return (input: AnalysisInput) => {
    const policy = config.resolveImprovementPolicy(
      input.repository,
      input.pipeline,
      availability(input.repository),
    );
    return JSON.stringify([policy.revision, policy.unavailableReason]);
  };
}

/** Connect policy through a port; improvement execution is deliberately not scheduled here. */
export function createImprovements(
  database: Database,
  config: ConfigService,
  now: () => number,
  availability: (repository: string) => ImprovementAvailability,
  refreshAvailability: (repository: string) => Promise<ImprovementAvailability>,
  execution?: {
    decisionEditor?: ImprovementDecisionEditorPort;
    decisionComparison?: ImprovementDecisionComparisonPort;
    decisionAuthorization?: ImprovementDecisionAuthorizationPort;
    analyzer?: AnalyzerPort;
    generator?: GeneratorPort;
    preparation?: GenerationPreparationPort;
    sourceVersions?: (scope: { repository: string; pipeline: string }) => Record<string, string>;
    discovery?: ImprovementDiscoveryPort;
    plan?: ImprovementProbePlanPort;
    experiments?: ImprovementProbeExperimentsPort;
    admission?: ImprovementAdmissionPort;
    log?: (message: string) => void;
    publish?: import('../../feature/improvements/ports/index.ts').ImprovementsPublishPort;
  },
  enabled = true,
) {
  let budget: PolicyBudgetService;
  const reserveAgent = async (request: PolicyBudgetRequest) => {
    await refreshAvailability(request.repository);
    return budget.reserve(request);
  };
  const services = createImprovementsServices({
    database,
    now,
    recoverProbeBackfill: enabled,
    ...execution,
    reserveAgent,
    admissionCondition: admissionCondition(config, availability),
    validateResponse: responseValidation(config),
    targetAvailable: (hypothesis) => targetAvailable(config, hypothesis),
    policy: statePolicy(config, availability),
  });
  budget = new PolicyBudgetService(
    services.agentBudget,
    {
      resolve: (scope) => ({
        policy: config.resolveImprovementPolicy(
          scope.repository,
          scope.pipeline,
          availability(scope.repository),
        ),
        global: config.improvementSettings({ level: 'global' }).effective.limits,
      }),
    },
    now,
  );
  const raw = services.agentBudget;
  return {
    ...executionServices(services),
    state: {
      list: services.state.list.bind(services.state),
      show: services.state.show.bind(services.state),
      metadata: services.state.metadata.bind(services.state),
      cancelCurrent: services.state.cancelCurrent.bind(services.state),
      pauseCurrent: services.state.pauseCurrent.bind(services.state),
      record: async (command: ImprovementCommand) => {
        const replay = services.state.replay(command);
        if (replay) return replay;
        // Control operations must remain possible even when discovery/configuration is broken.
        if (!['pause', 'wait', 'cancel', 'stale', 'fail'].includes(command.event.type))
          await refreshAvailability(command.repository);
        return services.state.record(command);
      },
    },
    agentBudget: {
      get: raw.get.bind(raw),
      usage: raw.usage.bind(raw),
      quotaUsage: raw.quotaUsage.bind(raw),
      reservations: raw.reservations.bind(raw),
      finish: raw.finish.bind(raw),
    },
    reserveAgent,
  };
}

function executionServices(services: ReturnType<typeof createImprovementsServices>) {
  const {
    repositoryMove,
    detection,
    analysis,
    generation,
    decisions,
    probes,
    hypotheses,
    handoff,
    discovery,
  } = services;
  return {
    repositoryMove,
    detection,
    analysis,
    generation,
    decisions,
    probes,
    hypotheses,
    handoff,
    discovery,
  };
}
