import type { BuildInfo } from '../platform/build/index.ts';
import { databasePath, socketPath } from '../platform/paths/index.ts';
import { snapshotProcesses, type PsRow } from '../platform/process/index.ts';
import type { SecretStore } from '../platform/secrets/index.ts';
import { Database } from '../platform/sqlite/index.ts';
import { createAttachmentsServices } from '../feature/attachments/services/index.ts';
import { createComposeServices } from '../feature/compose/services/index.ts';
import { createDeliveryServices } from '../feature/delivery/services/index.ts';
import type { IntegrationAdapterPort } from '../feature/integrations/ports/index.ts';
import type { ChannelFactoryPort } from '../feature/notifications/ports/index.ts';
import { type IntegrationsDependencies } from '../feature/integrations/services/index.ts';
import { createObserversServices } from '../feature/observers/services/index.ts';
import { createProcessesServices } from '../feature/processes/services/index.ts';
import { createQueueServices } from '../feature/queue/services/index.ts';
import {
  createRunsServices,
  type RunsServices,
  type VerificationInputsProvider,
} from '../feature/runs/services/index.ts';
import { createStatsServices } from '../feature/stats/services/index.ts';
import type { PanelControl, Request } from '../presentation/ipc/contract/index.ts';
import { handle } from '../presentation/ipc/handlers/index.ts';
import { Publisher } from '../presentation/ipc/publisher.ts';
import type { DaemonServices } from '../presentation/ipc/services.ts';
import { Snapshots } from '../presentation/ipc/snapshots.ts';

import { createActors, createIpcContext } from './actors.ts';
import { createProtectedArtifacts } from './verification/logs.ts';
import { syntaxVerification, templateGap } from './verification/syntax-backend.ts';
import { continuationReadPort } from './verification/continuation.ts';
import type { VerificationExecutionPort } from '../feature/runs/ports/index.ts';
import { wire } from './wire.ts';
import { createLower } from './services/lower.ts';
import { createApplicationImprovements } from './improvements/decisions/application.ts';
import { probeAdmissionPolicy } from './improvements/probe-policy.ts';
import { createImprovementAvailability } from './improvements/availability.ts';
import type { GeneratorPort } from '../feature/improvements/ports/index.ts';
import type { AnalyzerPort } from '../feature/improvements/ports/index.ts';
import { createNotifications } from './notifications/index.ts';
import { createLifecycle } from './lifecycle.ts';
import { readFeatureFlags, type FeatureFlags } from './feature-flags/read.ts';
import { DEFAULT_TIMINGS, type DaemonTimings } from './timings.ts';
import { declarePorts, runFiles, type Ports } from './wiring.ts';
import type { ApplicationContext } from './context/types.ts';
export type { ApplicationContext } from './context/types.ts';

export interface ApplicationOptions {
  /** Trusted observation/barrier adapter only; no command producer is installed by default. */
  verificationInputs?: VerificationInputsProvider;
  /** Trusted supervisor only; native CLIs without containment fail closed by default. */
  verificationExecution?: VerificationExecutionPort;
  stateDirectory: string;
  entry: string[];
  environment?: NodeJS.ProcessEnv;
  now?: () => number;
  observationClock?: ApplicationContext['observationClock'];
  /** Receives the messages of the daemon (a provider that cannot be reached); defaults to stderr. */
  log?: (message: string) => void;
  /** Time between the stop signal and SIGKILL for an agent; overrides `timings.stopGraceMs`. */
  graceMs?: number;
  /** Overrides of the durations the daemon waits for. */
  timings?: Partial<DaemonTimings>;
  /** Build the daemon reports to its clients; defaults to the build of this process. */
  build?: BuildInfo;
  /** Serves `web_status`, `web_start` and `web_stop`; without it the daemon refuses them. */
  panel?: PanelControl;
  /** How often subscribers get the background processes; defaults to 2 s. */
  processesIntervalMs?: number;
  /** Takes the process table; defaults to `ps`. */
  snapshotProcesses?: () => Promise<PsRow[]>;
  /** How often the daemon checks that its socket file is in place; defaults to 5 s. */
  socketCheckMs?: number;
  /** Channel kinds of the notifications besides the built-in ones, and the pause before a listener restarts; for tests. */
  notifications?: { kinds?: readonly ChannelFactoryPort[]; restartMs?: number };
  /** Trusted setup of the integrations; the first version builds in no adapter and uses the system store. */
  integrations?: {
    adapters?: readonly IntegrationAdapterPort[];
    secretStore?: SecretStore;
  } & Pick<
    Partial<IntegrationsDependencies>,
    'limits' | 'outboundTimeoutMs' | 'secretStep' | 'newGeneration'
  >;
  /** Trusted bounded analyzer adapter; runtimes without enforceable bounds fail closed. */
  improvementAnalyzer?: AnalyzerPort;
  improvementGenerator?: GeneratorPort;
}

/** The daemon as the socket serves it: the services of the features, the views, the events. */
export interface Application {
  /** Path of the daemon socket. */
  readonly socket: string;
  readonly timings: DaemonTimings;
  readonly featureFlags: FeatureFlags;
  readonly database: Database;
  readonly services: DaemonServices;
  handle(request: Request, actor?: string): Promise<unknown>;
  subscribe(send: (line: string) => void, logs?: boolean): () => void;
  start(): Promise<void>;
  stop(): Promise<void>;
}

const stderr = (message: string): void => console.error(`[aip] ${message}`);

type Lower = ReturnType<typeof createLower>;

/** The runs and the background processes: each needs the other, the processes get closures. */
function createRuns(context: ApplicationContext, lower: Lower) {
  const { options, timings, ports } = context;
  const syntax = syntaxVerification(options.stateDirectory);

  let runs: RunsServices | null = null;
  const built = (): RunsServices => {
    if (runs === null) throw new Error('the runs are not built yet');
    return runs;
  };
  const { processes } = createProcessesServices({
    roots: () => built().effects.agentRoots(),
    lookup: (id) => built().states.lookup(id),
    stopping: () => built().engine.stopping,
    takeProcesses: options.snapshotProcesses ?? (() => snapshotProcesses()),
    intervalMs: options.processesIntervalMs ?? timings.processStreamMs,
    cacheMs: timings.processCacheMs,
    killLookMs: timings.processKillLookMs,
    killGraceMs: timings.killGraceMs,
    publish: ports.processes.port,
  });
  const assembled = createRunsServices({
    checkFailureFingerprint: checkErrorFingerprint,
    ...context,
    ...lower,
    stateDirectory: options.stateDirectory,
    entry: options.entry,
    graceMs: options.graceMs ?? timings.stopGraceMs,
    queue: ports.queue.port,
    observe: ports.observe.port,
    notify: ports.notify.port,
    publish: ports.runs.port,
    diff: ports.diff.port,
    ...runFiles(ports),
    remoteMcp: ports.remoteMcp.port,
    registrySkills: ports.registrySkills.port,
    registryProject: ports.registryProject.port,
    commits: ports.commits.port,
    push: ports.push.port,
    stats: ports.stats.port,
    agentExit: processes,
    probePolicy: (repository) => probeAdmissionPolicy(lower.config, repository),
    verificationInputs:
      options.verificationInputs ?? (options.verificationExecution ? undefined : syntax.inputs),
    managedTemplateGap: templateGap(options.verificationExecution),
    verificationExecution: options.verificationExecution ?? syntax.execution,
    ...continuationReadPort(built, options, syntax.inputs, ports.verificationLogs.port),
  });
  runs = assembled.services;
  return { runs, processes, reserveProbe: assembled.reserveProbe };
}

/** The features above the runs, in the order of the graph. */
function createUpper(
  context: ApplicationContext,
  lower: Lower,
  runs: RunsServices,
  protectedArtifacts: ReturnType<typeof createProtectedArtifacts>,
) {
  const { options, database, now, ports } = context;
  const { config, registry, projects, tags } = lower;
  const delivery = createDeliveryServices({
    database,
    stateDirectory: options.stateDirectory,
    runs,
    now,
    publish: ports.delivery.port,
    config,
    authors: ports.authors.port,
  });
  const { attachments } = createAttachmentsServices({
    database,
    stateDirectory: options.stateDirectory,
    now,
    config,
    s3Credentials:
      context.environment.AWS_ACCESS_KEY_ID && context.environment.AWS_SECRET_ACCESS_KEY
        ? {
            accessKeyId: context.environment.AWS_ACCESS_KEY_ID,
            secretAccessKey: context.environment.AWS_SECRET_ACCESS_KEY,
            ...(context.environment.AWS_SESSION_TOKEN
              ? { sessionToken: context.environment.AWS_SESSION_TOKEN }
              : {}),
          }
        : null,
    log: stderr,
  });
  const queue = createQueueServices({
    managedTemplateGap: templateGap(options.verificationExecution),
    observationClock: context.observationClock,
    ...{ database, runs, tags, registry, config, now, attachments, log: stderr },
    repair: ports.repair.port,
    observe: ports.observe.port,
    publish: ports.queuePublish.port,
  });
  const observersServices = createObserversServices({
    ...{ database, runs, queue, registry, config, now },
    publish: ports.observers.port,
  });
  const { ledger, report } = createStatsServices({
    database,
    config,
    registry,
    states: runs.states,
    now,
    settingsCacheMs: context.timings.statsSettingsMs,
  });
  const notifications = createNotifications(context, lower, runs);
  return {
    delivery,
    ...protectedArtifacts,
    attachments,
    queue,
    observers: observersServices.observers,
    history: observersServices.history,
    stats: { ledger, report },
    notifications,
    compose: createComposeServices({
      database,
      registry,
      projects,
      tags,
      states: runs.states,
      queues: queue.store,
      control: queue.control,
      observers: observersServices.observers,
      integrations: lower.integrations.connections,
      notifications: notifications.subscriptions,
      links: lower.serviceRegistry.links,
      moveImprovementRepository: (from, to) => ports.improvementRepository.port.writeMove(from, to),
    }),
  };
}

/** Shared settings and resources for constructing the application services. */
function createContext(options: ApplicationOptions, ports: Ports): ApplicationContext {
  return {
    observationClock: options.observationClock ?? {
      epoch: crypto.randomUUID(),
      now: () => performance.now(),
    },
    options,
    environment: options.environment ?? process.env,
    timings: { ...DEFAULT_TIMINGS, ...options.timings },
    database: new Database(databasePath(options.stateDirectory)),
    socket: socketPath(options.stateDirectory),
    now: options.now ?? Date.now,
    ports,
  };
}

/** The one place that creates the database, the services of the features and the transport. */
export function createApplication(options: ApplicationOptions): Application {
  const { wiring, ports } = declarePorts();
  const context = createContext(options, ports);
  const featureFlags = readFeatureFlags(context.environment);
  const { database, timings } = context;
  const lower = createLower(context);
  const availability = createImprovementAvailability({ ...lower, now: context.now });
  const { runs, processes, reserveProbe } = createRuns(context, lower);
  const { identity, audit, access, actorOfRequest } = createActors({
    ...context,
    config: lower.config,
    registry: lower.registry,
  });
  const upper = createUpper(
    context,
    lower,
    runs,
    createProtectedArtifacts(context, runs, { ...lower, identity, access }),
  );
  const services: DaemonServices = {
    improvementsEnabled: featureFlags.isEnabled('IMPROVEMENTS'),
    now: context.now,
    ...lower,
    runs,
    processes,
    ...upper,
    identity,
    audit,
    access,
    ...createApplicationImprovements(
      context,
      lower,
      runs,
      availability,
      identity,
      access,
      reserveProbe,
      () => services.improvements,
      featureFlags.isEnabled('IMPROVEMENTS'),
    ),
    improvementAvailability: availability.read,
  };
  const snapshots = new Snapshots(services);
  const publisher = new Publisher(services, snapshots);
  wire(ports, services, publisher);
  wiring.check();
  const ipc = createIpcContext(services, snapshots, options);
  const lifecycle = createLifecycle(services, database, ipc.log);
  return {
    socket: context.socket,
    timings,
    database,
    services,
    featureFlags,
    handle: (request, actorId) => handle(request, { ...ipc, actor: actorOfRequest(actorId) }),
    subscribe: (send, logs) => publisher.subscribe(send, logs),
    start: () => startApplication(services, lifecycle),
    stop: () => lifecycle.stop(),
  };
}

/** Restore spending before discovery yields: requests during startup see the old plans. */
async function startApplication(
  services: DaemonServices,
  lifecycle: ReturnType<typeof createLifecycle>,
): Promise<void> {
  services.runs.probes.restore();
  await lifecycle.start();
}
import { checkErrorFingerprint } from '../feature/agents/clients/policy/index.ts';
