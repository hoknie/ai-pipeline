import type { ProvidersService } from '../../feature/agents/services/index.ts';
import type { AccessService } from '../../feature/access/services/index.ts';
import type { AuditLog } from '../../feature/audit/services/index.ts';
import type { ImprovementsServices } from '../../feature/improvements/services/index.ts';
import type { ImprovementAdmissionPort } from '../../feature/improvements/ports/index.ts';
import type {
  PolicyBudgetRequest,
  AgentBudgetReservation,
  ImprovementCommand,
  ImprovementState,
  DecisionAction,
  DecisionCommand,
  DecisionControlCommand,
  DecisionContext,
} from '../../feature/improvements/types/index.ts';
import type {
  ArtifactService,
  VerificationLogsService,
} from '../../feature/artifacts/services/index.ts';
import type { AttachmentService } from '../../feature/attachments/services/index.ts';
import type { ComposeServices } from '../../feature/compose/services/index.ts';
import type { DeliveryServices } from '../../feature/delivery/services/index.ts';
import type {
  ObserverHistoryService,
  ObserverService,
} from '../../feature/observers/services/index.ts';
import type { IdentityServices } from '../../feature/identity/services/index.ts';
import type { IntegrationsServices } from '../../feature/integrations/services/index.ts';
import type { NotificationsServices } from '../../feature/notifications/services/index.ts';
import type { NetworkMonitor } from '../../feature/network/services/index.ts';
import type { ProcessService } from '../../feature/processes/services/index.ts';
import type { QueueServices } from '../../feature/queue/services/index.ts';
import type { ProjectService, RegistryService } from '../../feature/repos/services/index.ts';
import type { RunsServices } from '../../feature/runs/services/index.ts';
import type { ServiceRegistryServices } from '../../feature/service-registry/services/index.ts';
import type { StatsServices } from '../../feature/stats/services/index.ts';
import type { ConfigService } from '../../feature/swarm-config/services/index.ts';
import type { ImprovementAvailability } from '../../feature/swarm-config/types/index.ts';
import type {
  ConfigEditService,
  SharedConfigService,
} from '../../feature/swarm-edit/services/index.ts';
import type { TagCatalogService } from '../../feature/tags/services/index.ts';
import type { Actor } from '../../feature/identity/types/index.ts';

/** The services of the features the transport of the daemon reads and calls. */
export interface DaemonServices {
  /** Startup snapshot, never the environment of a client. Missing means unavailable. */
  improvementsEnabled?: boolean;
  improvementQuotas?: (
    repository?: string,
    pipeline?: string,
  ) => import('../../feature/swarm-config/types/index.ts').ImprovementQuota[];
  improvementResearchComparison?: (
    experimentId: string,
    repository: string,
  ) => Promise<import('../../feature/improvements/types/index.ts').ResearchComparison | null>;
  now: () => number;
  config: ConfigService;
  providers: ProvidersService;
  network: NetworkMonitor;
  registry: RegistryService;
  projects: ProjectService;
  tags: TagCatalogService;
  edits: ConfigEditService;
  shared: SharedConfigService;
  runs: RunsServices;
  processes: ProcessService;
  delivery: DeliveryServices;
  artifacts: ArtifactService;
  verificationLogs: VerificationLogsService;
  attachments: AttachmentService;
  queue: QueueServices;
  observers: ObserverService;
  history: ObserverHistoryService;
  stats: StatsServices;
  integrations: IntegrationsServices;
  serviceRegistry: ServiceRegistryServices;
  notifications: NotificationsServices;
  compose: ComposeServices;
  identity: IdentityServices;
  audit: AuditLog;
  access: AccessService;
  improvementDecisionContexts: {
    confirmations?: {
      confirmation(
        id: string,
      ): import('../../feature/improvements/types/index.ts').DecisionConfirmation | undefined;
      saveConfirmation(
        id: string,
        value: import('../../feature/improvements/types/index.ts').DecisionConfirmation,
      ): void;
      pruneConfirmations(now: number): void;
      confirmationCount(): number;
      requestFingerprint(id: string): string | undefined;
      bindRequest(id: string, fingerprint: string, receiptId: string): void;
    };
    read(actor: Actor): DecisionContext;
    confirmed(
      session: string,
      request: (DecisionCommand | DecisionControlCommand) & { action: DecisionAction },
      proof: { sessionId: string; expiresAt: number; signature: string },
    ): DecisionContext;
    confirmedLocal(
      proof: { sessionId: string; expiresAt: number; signature: string },
      request: (DecisionCommand | DecisionControlCommand) & { action: DecisionAction },
    ): DecisionContext;
  };
  improvements: Omit<ImprovementsServices, 'agentBudget' | 'state'> & {
    state: Pick<
      ImprovementsServices['state'],
      'list' | 'show' | 'metadata' | 'cancelCurrent' | 'pauseCurrent'
    > & {
      record(command: ImprovementCommand): Promise<ImprovementState>;
    };
    agentBudget: Pick<
      ImprovementsServices['agentBudget'],
      'get' | 'usage' | 'quotaUsage' | 'reservations' | 'finish'
    >;
    admission: ImprovementAdmissionPort;
    reserveAgent(request: PolicyBudgetRequest): Promise<AgentBudgetReservation>;
  };
  improvementAvailability(repository: string): Promise<ImprovementAvailability>;
}
