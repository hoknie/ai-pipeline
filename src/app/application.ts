import type { BuildInfo } from '../platform/build/index.ts';
import { databasePath, socketPath } from '../platform/paths/index.ts';
import { snapshotProcesses, type PsRow } from '../platform/process/index.ts';
import type { SecretStore } from '../platform/secrets/index.ts';
import { Database } from '../platform/sqlite/index.ts';
import { createAttachmentsServices } from '../feature/attachments/services/index.ts';
import { createArtifactsServices } from '../feature/artifacts/services/index.ts';
import { createComposeServices } from '../feature/compose/services/index.ts';
import { createDeliveryServices } from '../feature/delivery/services/index.ts';
import type { IntegrationAdapterPort } from '../feature/integrations/ports/index.ts';
import type { ChannelFactoryPort } from '../feature/notifications/ports/index.ts';
import { type IntegrationsDependencies } from '../feature/integrations/services/index.ts';
import { createObserversServices } from '../feature/observers/services/index.ts';
import { createProcessesServices } from '../feature/processes/services/index.ts';
import { createQueueServices } from '../feature/queue/services/index.ts';
import { createRunsServices, type RunsServices } from '../feature/runs/services/index.ts';
import { createStatsServices } from '../feature/stats/services/index.ts';
import type { PanelControl, Request } from '../presentation/ipc/contract/index.ts';
import { handle } from '../presentation/ipc/handlers/index.ts';
import { Publisher } from '../presentation/ipc/publisher.ts';
import type { DaemonServices } from '../presentation/ipc/services.ts';
import { Snapshots } from '../presentation/ipc/snapshots.ts';

import { createActors, createIpcContext } from './actors.ts';
import { wire } from './wire.ts';
import { createLower } from './services/lower.ts';
import { createImprovements } from './improvements/create.ts';
import { improvementAdmission } from './improvements/admission.ts';
import { probeAdmissionPolicy } from './improvements/probe-policy.ts';
import { createImprovementAvailability } from './improvements/availability.ts';
import { improvementDiscovery } from './improvements/discovery.ts';
import { improvementAnalyzer } from './improvements/analyzer.ts';
import type { AnalyzerPort } from '../feature/improvements/ports/index.ts';
import { createNotifications } from './notifications/index.ts';
import { createLifecycle } from './lifecycle.ts';
import { DEFAULT_TIMINGS, type DaemonTimings } from './timings.ts';
import { declarePorts, runFiles, type Ports } from './wiring.ts';

export interface ApplicationOptions {
  stateDirectory: string;
  entry: string[];
  environment?: NodeJS.ProcessEnv;
  now?: () => number;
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
}

/** The daemon as the socket serves it: the services of the features, the views, the events. */
export interface Application {
  /** Path of the daemon socket. */
  readonly socket: string;
  readonly timings: DaemonTimings;
  readonly database: Database;
  readonly services: DaemonServices;
  handle(request: Request, actor?: string): Promise<unknown>;
  subscribe(send: (line: string) => void, logs?: boolean): () => void;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface ApplicationContext {
  options: ApplicationOptions;
  environment: NodeJS.ProcessEnv;
  timings: DaemonTimings;
  database: Database;
  socket: string;
  now: () => number;
  ports: Ports;
}

const stderr = (message: string): void => console.error(`[aip] ${message}`);

type Lower = ReturnType<typeof createLower>;

function improvementExecution(
  context: ApplicationContext,
  lower: Lower,
  runs: RunsServices,
  availability: ReturnType<typeof createImprovementAvailability>,
  services: () => DaemonServices['improvements'],
) {
  return {
    analyzer:
      context.options.improvementAnalyzer ?? improvementAnalyzer(lower.config, lower.agents),
    discovery: improvementDiscovery({
      services,
      config: lower.config,
      registry: lower.registry,
      runs,
      now: context.now,
      availability: availability.read,
      log: context.options.log ?? stderr,
    }),
    log: context.options.log ?? stderr,
  };
}

/** The runs and the background processes: each needs the other, the processes get closures. */
function createRuns(context: ApplicationContext, lower: Lower) {
  const { options, timings, ports } = context;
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
  });
  runs = assembled.services;
  return { runs, processes, reserveProbe: assembled.reserveProbe };
}

/** The features above the runs, in the order of the graph. */
function createUpper(context: ApplicationContext, lower: Lower, runs: RunsServices) {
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
  const { artifacts } = createArtifactsServices({
    database,
    stateDirectory: options.stateDirectory,
    runs,
    now,
    publish: ports.artifacts.port,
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
    artifacts,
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

/** The one place that creates the database, the services of the features and the transport. */
export function createApplication(options: ApplicationOptions): Application {
  const environment = options.environment ?? process.env;
  const timings: DaemonTimings = { ...DEFAULT_TIMINGS, ...options.timings };
  const database = new Database(databasePath(options.stateDirectory));
  const { wiring, ports } = declarePorts();
  const context: ApplicationContext = {
    options,
    environment,
    timings,
    database,
    socket: socketPath(options.stateDirectory),
    now: options.now ?? Date.now,
    ports,
  };
  const lower = createLower(context);
  const availability = createImprovementAvailability({ ...lower, now: context.now });
  const { runs, processes, reserveProbe } = createRuns(context, lower);
  const upper = createUpper(context, lower, runs);
  const { identity, audit, access, actorOfRequest } = createActors({
    ...context,
    config: lower.config,
    registry: lower.registry,
  });
  const services: DaemonServices = {
    now: context.now,
    ...lower,
    runs,
    processes,
    ...upper,
    identity,
    audit,
    access,
    improvements: {
      ...createImprovements(
        database,
        lower.config,
        context.now,
        availability.cached,
        availability.read,
        improvementExecution(context, lower, runs, availability, () => services.improvements),
      ),
      admission: improvementAdmission({
        config: lower.config,
        runs,
        availability: availability.read,
        now: context.now,
        reserve: reserveProbe,
      }),
    },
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
    handle: (request, actorId) => handle(request, { ...ipc, actor: actorOfRequest(actorId) }),
    subscribe: (send, logs) => publisher.subscribe(send, logs),
    start: async () => {
      // Restore spending before discovery yields: requests during startup see the old plans.
      runs.probes.restore();
      await Promise.all(lower.registry.entries().map((entry) => availability.read(entry.path)));
      await lifecycle.start();
    },
    stop: () => lifecycle.stop(),
  };
}
