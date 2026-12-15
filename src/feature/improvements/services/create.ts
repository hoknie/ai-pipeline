import type { Database } from '../../../platform/sqlite/index.ts';
import { ImprovementDecisionsService } from './decisions/service.ts';
import { candidateSuppression } from './generation/suppression.ts';
import { ImprovementDecisionsRepository } from '../repositories/decisions.ts';
import { DecisionPreviewsRepository } from '../repositories/decision-previews.ts';
import type {
  ImprovementDecisionAuthorizationPort,
  ImprovementDecisionComparisonPort,
  ImprovementDecisionEditorPort,
} from '../ports/decisions.ts';
import type { ImprovementPolicyPort } from '../ports/index.ts';
import { ImprovementStateRepository } from '../repositories/index.ts';
import { AgentBudgetRepository } from '../repositories/agent-budget.ts';
import { AgentBudgetService } from './agent-budget.ts';
import { ImprovementStateService } from './state.ts';
import { DetectionRepository } from '../repositories/detection.ts';
import { AnalysisRepository } from '../repositories/analysis.ts';
import { HypothesisHandoffRepository } from '../repositories/handoff.ts';
import { DetectionService } from './detection.ts';
import { AnalysisService } from './analysis.ts';
import { HypothesisHandoffService } from './handoff.ts';
import { HypothesesService } from './hypotheses.ts';
import { ImprovementDiscoveryService } from './discovery.ts';
import type { AnalyzerPort } from '../ports/analysis.ts';
import type { ImprovementDiscoveryPort } from '../ports/discovery.ts';
import type {
  AnalysisInput,
  PolicyBudgetRequest,
  AgentBudgetReservation,
  Hypothesis,
} from '../types/index.ts';
import { unavailable } from '../../../platform/errors/index.ts';
import { ImprovementRepositoryMoveRepository } from '../repositories/repository-move.ts';
import { ImprovementRepositoryMoveService } from './repository-move.ts';
import { GenerationRepository } from '../repositories/generation.ts';
import { ProbeIntentsRepository } from '../repositories/probe-intents.ts';
import { GenerationCallRepository } from '../repositories/generation-call.ts';
import { GenerationCallService } from './generation/call.ts';
import { GenerationService } from './generation/service.ts';
import { ProbeAutomationService } from './automation/probes.ts';
import { ProbeBackfillService } from './automation/backfill.ts';
import { ProbeBackfillRepository } from '../repositories/probe-backfill.ts';
import type { GeneratorPort } from '../ports/generation.ts';
import type { GenerationPreparationPort } from '../ports/generation-preparation.ts';
import type {
  ImprovementAdmissionPort,
  ImprovementProbeExperimentsPort,
  ImprovementProbePlanPort,
} from '../ports/index.ts';

const unboundedAnalyzer: AnalyzerPort = {
  guarantee: () => ({
    model: 'runtime-one-shot',
    guaranteed: false,
    upperBound: 0,
    upperBoundTokens: 0,
    timeoutMs: 0,
  }),
  analyze: async () => {
    throw unavailable('improvements.budget_unbounded', 'Runtime cannot guarantee analysis bounds');
  },
};

/** Pending bindings are durable data, not authority to publish a decision. */
export function createDecisionConfirmations(
  database: Database,
): Pick<
  DecisionPreviewsRepository,
  | 'confirmation'
  | 'saveConfirmation'
  | 'pruneConfirmations'
  | 'confirmationCount'
  | 'requestFingerprint'
  | 'bindRequest'
> {
  return new DecisionPreviewsRepository(database);
}

export interface ImprovementsServices {
  decisions?: ImprovementDecisionsService;
  repositoryMove: ImprovementRepositoryMoveService;
  state: ImprovementStateService;
  agentBudget: AgentBudgetService;
  detection: DetectionService;
  analysis: AnalysisService;
  hypotheses: HypothesesService;
  handoff: HypothesisHandoffService;
  discovery: ImprovementDiscoveryService;
  generation: GenerationService;
  /** The automatic probe dispatcher; present when its ports are wired by the composition root. */
  probes?: ProbeAutomationService;
}
interface ImprovementsDependencies {
  /** Composition may retain storage without running experimental recovery. */
  recoverProbeBackfill?: boolean;
  publish?: import('../ports/index.ts').ImprovementsPublishPort;
  decisionEditor?: ImprovementDecisionEditorPort;
  decisionComparison?: ImprovementDecisionComparisonPort;
  decisionAuthorization?: ImprovementDecisionAuthorizationPort;
  database: Database;
  policy: ImprovementPolicyPort;
  now: () => number;
  analyzer?: AnalyzerPort;
  generator?: GeneratorPort;
  preparation?: GenerationPreparationPort;
  sourceVersions?: (scope: { repository: string; pipeline: string }) => Record<string, string>;
  admissionCondition?: (input: AnalysisInput) => string;
  reserveAgent?: (request: PolicyBudgetRequest) => Promise<AgentBudgetReservation>;
  validateResponse?: ConstructorParameters<typeof HypothesesService>[0]['validate'];
  targetAvailable?: (hypothesis: Hypothesis) => boolean;
  discovery?: ImprovementDiscoveryPort;
  /** The ports of the automatic probes; without them no dispatcher is built. */
  plan?: ImprovementProbePlanPort;
  experiments?: ImprovementProbeExperimentsPort;
  admission?: ImprovementAdmissionPort;
  log?: (message: string) => void;
}

function createGenerationCall(
  dependencies: ImprovementsDependencies,
  agentBudget: AgentBudgetService,
) {
  return new GenerationCallService(
    new GenerationCallRepository(dependencies.database),
    {
      reserve:
        dependencies.reserveAgent ??
        (async () => {
          throw unavailable('improvements.generation_unavailable', 'Generation unavailable');
        }),
    },
    agentBudget,
    dependencies.generator ?? {
      guarantee: () => null,
      generate: async () => {
        throw unavailable('improvements.generation_unavailable', 'Generation unavailable');
      },
    },
    dependencies.now,
  );
}

function createAnalysis(dependencies: ImprovementsDependencies, agentBudget: AgentBudgetService) {
  return new AnalysisService(
    new AnalysisRepository(dependencies.database),
    {
      condition: dependencies.admissionCondition,
      reserve:
        dependencies.reserveAgent ??
        (async () => {
          throw unavailable(
            'improvements.analysis_unavailable',
            'Bounded analysis admission unavailable',
          );
        }),
    },
    agentBudget,
    dependencies.analyzer ?? unboundedAnalyzer,
    dependencies.now,
  );
}

function createDecisions(
  dependencies: ImprovementsDependencies,
  state: ImprovementStateService,
  probes: ProbeIntentsRepository,
) {
  if (
    !dependencies.decisionEditor ||
    !dependencies.decisionComparison ||
    !dependencies.decisionAuthorization
  )
    return {};
  return {
    decisions: new ImprovementDecisionsService({
      previews: new DecisionPreviewsRepository(dependencies.database),
      database: dependencies.database,
      repository: new ImprovementDecisionsRepository(dependencies.database),
      generation: new GenerationRepository(dependencies.database),
      probes,
      state,
      now: dependencies.now,
      editor: dependencies.decisionEditor,
      comparison: dependencies.decisionComparison,
      authorization: dependencies.decisionAuthorization,
      suppressionThreshold: (hypothesis) =>
        dependencies.preparation?.policy(hypothesis).minRoots ?? Number.MAX_SAFE_INTEGER,
    }),
  };
}

function createProbes(
  dependencies: ImprovementsDependencies,
  state: ImprovementStateService,
  repository: ProbeIntentsRepository,
) {
  if (!dependencies.plan || !dependencies.experiments || !dependencies.admission) return undefined;
  return new ProbeAutomationService({
    repository,
    state,
    policy: dependencies.policy,
    plan: dependencies.plan,
    experiments: dependencies.experiments,
    admission: dependencies.admission,
    now: dependencies.now,
    log: dependencies.log,
    suppressed: (current) => {
      const hypothesis = current.entities.find((e) => e.kind === 'hypothesis');
      const candidate = current.entities.find((e) => e.kind === 'candidate');
      return (
        !!hypothesis &&
        !!candidate &&
        candidateSuppression(
          new GenerationRepository(dependencies.database),
          hypothesis,
          dependencies.preparation?.policy(hypothesis).minRoots ?? Number.MAX_SAFE_INTEGER,
          candidate.provenance?.operation,
        ).blocked
      );
    },
  });
}

export function createImprovementsServices(
  dependencies: ImprovementsDependencies,
): ImprovementsServices {
  const agentBudget = new AgentBudgetService(
    dependencies.database,
    new AgentBudgetRepository(dependencies.database),
    dependencies.publish,
  );
  const state = new ImprovementStateService({
    repository: new ImprovementStateRepository(dependencies.database),
    policy: dependencies.policy,
    now: dependencies.now,
    publish: dependencies.publish,
  });
  const detection = new DetectionService({
    database: dependencies.database,
    repository: new DetectionRepository(dependencies.database),
    now: dependencies.now,
  });
  const analysis = createAnalysis(dependencies, agentBudget);
  const generationCall = createGenerationCall(dependencies, agentBudget);
  const probeIntents = new ProbeIntentsRepository(dependencies.database);
  if (dependencies.recoverProbeBackfill !== false)
    new ProbeBackfillService(
      new ProbeBackfillRepository(dependencies.database),
      probeIntents,
    ).recover();
  const probes = createProbes(dependencies, state, probeIntents);
  return {
    ...createDecisions(dependencies, state, probeIntents),
    repositoryMove: new ImprovementRepositoryMoveService(
      new ImprovementRepositoryMoveRepository(dependencies.database),
    ),
    agentBudget,
    state,
    detection,
    analysis,
    generation: new GenerationService({
      repository: new GenerationRepository(dependencies.database),
      state,
      call: generationCall,
      preparation: dependencies.preparation,
      probeIntents,
    }),
    hypotheses: new HypothesesService({
      state,
      detection,
      analysis,
      sourceVersions: dependencies.sourceVersions,
      validate:
        dependencies.validateResponse ??
        (() => {
          throw unavailable('improvements.analysis_unavailable', 'Response validation unavailable');
        }),
    }),
    handoff: new HypothesisHandoffService({
      state,
      policy: dependencies.policy,
      repository: new HypothesisHandoffRepository(dependencies.database),
      targetAvailable: dependencies.targetAvailable,
    }),
    discovery: new ImprovementDiscoveryService(
      dependencies.discovery ?? { scan: async () => undefined },
      dependencies.log ?? (() => undefined),
    ),
    ...(probes ? { probes } : {}),
  };
}
