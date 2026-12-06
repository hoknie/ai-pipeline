import { join } from 'node:path';

import { invalid } from '../../../platform/errors/index.ts';
import type { Database } from '../../../platform/sqlite/index.ts';
import type { AgentsService } from '../../agents/services/index.ts';
import type { NetworkMonitor } from '../../network/services/index.ts';
import type { RegistryService } from '../../repos/services/index.ts';
import type { ConfigService } from '../../swarm-config/services/index.ts';
import { defaultQueue } from '../../swarm-config/types/index.ts';
import type {
  AgentExitPort,
  DiffPort,
  ObservePort,
  QueueAdvancePort,
  RegistrySkillsPort,
  RemoteMcpPort,
  RegistryProjectPort,
  RunAttachmentsPort,
  RunCheckpointsPort,
  RunNotifyPort,
  RunCommitsPort,
  RunPushPort,
  RunStatsPort,
  RunsPublishPort,
} from '../ports/index.ts';
import {
  AttemptHistoryRepository,
  FinishedRunRepository,
  LessonStorage,
  LessonsRepository,
  ProbeAdmissionRepository,
  ProbeFiles,
  RunRepository,
} from '../repositories/index.ts';

import { RunArchive } from './archive.ts';
import { probeCheck } from './probes/check.ts';
import { RunProbes } from './probes/service.ts';
import { verifyProbeLaunchDependencies } from './probes/admitted/dependencies.ts';
import { verifyPhysicalProbeInput } from './probes/admitted/physical-start.ts';
import { reserveProbes, type ProbeAdmissions } from './probes/admission.ts';
import type { ProbeAdmissionOptions, ProbeAdmissionPolicy, ProbeQueue } from '../types/index.ts';
import type { EffectTimings } from './effects/context.ts';
import { RunEffects } from './effects/effects.ts';
import { RunCleanup } from './cleanup/index.ts';
import { RunEngine, type VerificationPreflight } from './engine.ts';
import { RunLessons } from './lessons/index.ts';
import { RunReads } from './reads.ts';
import { RunRequests } from './requests.ts';
import { RunStates } from './states.ts';
import { RunAttemptHistoryService } from './attempt-history.ts';
import { limitsProblem, PROBE_LIMITS } from '../types/index.ts';
import type { VerificationLogsPort } from '../ports/verification/logs.ts';
import { RunVerificationService } from './verification/service.ts';
import type { VerificationInputsProvider } from './verification/context.ts';

export interface RunsDependencies {
  verificationLogs?: VerificationLogsPort;
  verificationInputs?: VerificationInputsProvider;
  probePolicy?: (repository: string | null) => ProbeAdmissionPolicy;
  database: Database;
  /** The state directory: the lessons files live under `lessons/` in it. */
  stateDirectory: string;
  now: () => number;
  agents: AgentsService;
  config: ConfigService;
  network: NetworkMonitor;
  registry: RegistryService;
  socket: string;
  environment: NodeJS.ProcessEnv;
  entry: string[];
  graceMs: number | undefined;
  timings: EffectTimings & { wakeMarginMs: number };
  queue: QueueAdvancePort;
  observe: ObservePort;
  /** Hears about every saved run; a test that does not care may leave it out. */
  notify?: RunNotifyPort;
  publish: RunsPublishPort;
  diff: DiffPort;
  agentExit: AgentExitPort;
  attachments: RunAttachmentsPort;
  checkpoints?: RunCheckpointsPort;
  remoteMcp: RemoteMcpPort;
  registrySkills: RegistrySkillsPort;
  registryProject: RegistryProjectPort;
  commits: RunCommitsPort;
  push: RunPushPort;
  stats: RunStatsPort;
}

export interface RunsServices {
  verification: RunVerificationService;
  attemptHistory: RunAttemptHistoryService;
  lessons: RunLessons;
  states: RunStates;
  engine: RunEngine;
  effects: RunEffects;
  requests: RunRequests;
  probes: RunProbes;
  reads: RunReads;
  cleanup: RunCleanup;
}

function queueLimit(config: ConfigService) {
  const queue = config.queueSettings();
  // A wrong `queue` section: the project mode with the default limit and no pools.
  const settings = typeof queue === 'string' ? defaultQueue() : queue;
  return {
    kind: settings.scope === 'global' ? ('machine' as const) : ('repository' as const),
    max: settings.max,
    pools: settings.pools,
    defaultPool: settings.defaultPool,
  };
}

function createStates(
  database: Database,
  runs: RunRepository,
  finished: FinishedRunRepository,
  now: () => number,
): RunStates {
  return new RunStates({ database, runs, finished, now });
}

function createReads(
  states: RunStates,
  effects: RunEffects,
  agents: AgentsService,
  finished: FinishedRunRepository,
): RunReads {
  return new RunReads({
    states,
    effects,
    agents,
    persistedIds: () => finished.persistedIds(),
    persistedLogRefs: () => finished.persistedLogRefs(),
  });
}

function createEngine(
  dependencies: RunsDependencies,
  states: RunStates,
  prepare: VerificationPreflight['prepare'],
): RunEngine {
  return new RunEngine({
    states,
    verification: { prepare },
    now: dependencies.now,
    wakeMarginMs: dependencies.timings.wakeMarginMs,
    queue: dependencies.queue,
    observe: dependencies.observe,
    notify: dependencies.notify ?? { runChanged: () => undefined },
    publish: dependencies.publish,
    network: () => dependencies.network.snapshot(),
    limit: () => queueLimit(dependencies.config),
  });
}

export function createRunsServices(dependencies: RunsDependencies): {
  services: RunsServices;
  reserveProbe(
    request: { id: string; run: string; runs: number; now: number } & ProbeAdmissionOptions,
  ): void;
} {
  const { database, now } = dependencies;
  // A broken constant of the probe budget stops the daemon here, before any repository reads it.
  const limitsProblemText = limitsProblem(PROBE_LIMITS);
  if (limitsProblemText !== null) throw invalid('probe.budget', limitsProblemText);
  const runs = new RunRepository(database);
  const finished = new FinishedRunRepository(database, runs);
  const states = createStates(database, runs, finished, now);
  const engine = createEngine(dependencies, states, (state, event) =>
    verification.prepare(state, event),
  );
  const verification = new RunVerificationService({
    engine,
    states,
    now,
    logs: dependencies.verificationLogs,
    inputs: dependencies.verificationInputs,
  });
  const lessons = new RunLessons({
    runs: new LessonsRepository(database),
    storage: new LessonStorage(join(dependencies.stateDirectory, 'lessons')),
    now,
  });
  const { effects, probeStore } = probeEffects(dependencies, lessons, engine, states);
  engine.attach(effects);
  const { registry, config, agents } = dependencies;
  const admissions: ProbeAdmissions = {
    repository: new ProbeAdmissionRepository(database, PROBE_LIMITS),
    states,
    policy: dependencies.probePolicy,
    completed: () => probes.completed(),
    restore: () => probes.restore(),
  };
  const requests = new RunRequests({ states, engine, effects, registry, config, now, admissions });
  // The probes see the engine as their queue, plus the hold of the task queues for automatic plans.
  const probeQueue = probeQueueOf(engine, dependencies.queue);
  const probes = new RunProbes({
    states,
    launcher: requests,
    store: probeStore,
    config,
    check: probeCheck,
    queue: probeQueue,
    now,
    stats: dependencies.stats,
    verifyInput: (experiment, source) =>
      verifyProbeLaunchDependencies(experiment, source, dependencies),
    admissions,
    probeRuns: () => admissions.repository.probes(),
  });
  engine.attachProbes(probes);
  return {
    // Assembly capability only: never attach this primitive to the published runs service.
    reserveProbe: (request) => reserveProbes(admissions, request),
    services: {
      verification,
      attemptHistory: new RunAttemptHistoryService(new AttemptHistoryRepository(database)),
      lessons,
      states,
      engine,
      effects,
      requests,
      probes,
      reads: createReads(states, effects, agents, finished),
      cleanup: new RunCleanup({ engine, diff: dependencies.diff }),
    },
  };
}

function probeEffects(
  dependencies: RunsDependencies,
  lessons: RunLessons,
  engine: RunEngine,
  states: RunStates,
) {
  const probeStore = new ProbeFiles(join(dependencies.stateDirectory, 'probes'));
  const effects = new RunEffects({
    ...dependencies,
    lessons,
    context: engine,
    verifyProbeInput: (state, materialized) =>
      verifyPhysicalProbeInput(state, probeStore, states, dependencies, materialized),
  });
  return { effects, probeStore };
}

function probeQueueOf(engine: RunEngine, queue: QueueAdvancePort): ProbeQueue {
  return {
    serial: (work) => engine.serial(work),
    get stopping() {
      return engine.stopping;
    },
    automaticProbeHold: (repository, experimentId, provider, runId, issuing) =>
      queue.automaticProbeHold === undefined
        ? 'automatic probe policy is unavailable'
        : queue.automaticProbeHold(repository, experimentId, provider, runId, issuing),
  };
}

/** The stored runs without the engine: what the maintenance of the state directory reads. */
export function createRunArchive(database: Database): RunArchive {
  const runs = new RunRepository(database);
  return new RunArchive(runs, new FinishedRunRepository(database, runs));
}
