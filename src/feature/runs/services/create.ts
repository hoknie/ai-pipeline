import { join } from 'node:path';

import { invalid } from '../../../platform/errors/index.ts';
import type { Database } from '../../../platform/sqlite/index.ts';
import type { AgentsService } from '../../agents/services/index.ts';
import type { NetworkMonitor } from '../../network/services/index.ts';
import type { RegistryService } from '../../repos/services/index.ts';
import type { ConfigService } from '../../swarm-config/services/index.ts';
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
import {
  limitsProblem,
  PROBE_LIMITS,
  type ProbeAdmissionOptions,
  type ProbeAdmissionPolicy,
} from '../types/index.ts';
import type { EffectDependencies, EffectTimings } from './effects/context.ts';
import { RunEffects } from './effects/effects.ts';
import { RunCleanup } from './cleanup/index.ts';
import { RunEngine, type VerificationPreflight } from './engine.ts';
import { RunLessons } from './lessons/index.ts';
import { RunReads } from './reads.ts';
import { RunRequests } from './requests.ts';
import { RunStates } from './states.ts';
import { RunAttemptHistoryService } from './attempt-history.ts';
import type { VerificationLogsPort } from '../ports/verification/logs.ts';
import { RunVerificationService } from './verification/service.ts';
import { RunVerificationHandoff } from './verification/handoff.ts';
import type { VerificationInputsProvider } from './verification/context.ts';
import type { VerificationExecutionPort } from '../ports/verification/execution.ts';
import { RunChecksService } from './verification/checks.ts';
import {
  guardVerificationReports,
  guardedVerificationInputs,
} from './verification/report-inputs/guard.ts';
import { probeQueueOf, queueLimit } from './assembly/queues.ts';
import { createReads } from './assembly/create.ts';

export interface RunsDependencies {
  checkFailureFingerprint?: import('./verification/checks.ts').RunChecksDependencies['checkFailureFingerprint'];
  observationClock?: EffectDependencies['observationClock'];
  continuationFacts?: EffectDependencies['continuationFacts'];
  verificationExecution?: VerificationExecutionPort;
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
  checks: RunChecksService;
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

function createStates(
  database: Database,
  runs: RunRepository,
  finished: FinishedRunRepository,
  now: () => number,
): RunStates {
  // A broken constant of the probe budget stops the daemon before loading any runs.
  const limitsProblemText = limitsProblem(PROBE_LIMITS);
  if (limitsProblemText !== null) throw invalid('probe.budget', limitsProblemText);
  return new RunStates({ database, runs, finished, now });
}

function createLessons(dependencies: RunsDependencies): RunLessons {
  return new RunLessons({
    runs: new LessonsRepository(dependencies.database),
    storage: new LessonStorage(join(dependencies.stateDirectory, 'lessons')),
    now: dependencies.now,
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
  const runs = new RunRepository(database);
  const finished = new FinishedRunRepository(database, runs);
  const states = createStates(database, runs, finished, now);
  const { engine, verification, handoff, execution } = createVerification(
    dependencies,
    states,
    (id, group) => checks.hasActive(id, group),
  );
  const lessons = createLessons(dependencies);
  const { effects, probeStore } = probeEffects(
    {
      ...dependencies,
      verificationHandoff: handoff,
      runUnitFinal: (state, group, seq) =>
        checks.runFinal(state, group, seq, () => handoff.released(state, group, seq)),
    },
    lessons,
    engine,
    states,
    (state) => checks.changed(state),
  );
  const checks = createVerificationChecks(
    { ...dependencies, verificationExecution: execution },
    states,
    engine,
    effects,
    verification,
  );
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
      checks,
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

function createVerificationChecks(
  deps: RunsDependencies,
  states: RunStates,
  engine: RunEngine,
  effects: RunEffects,
  verification: RunVerificationService,
) {
  const checks = new RunChecksService({
    checkFailureFingerprint: deps.checkFailureFingerprint,
    observationClock: deps.observationClock,
    states,
    engine,
    effects,
    verification,
    now: deps.now,
    logs: deps.verificationLogs,
    inputs: guardedVerificationInputs(deps.verificationInputs, (id, group) =>
      checks.hasActive(id, group),
    ),
    execution: deps.verificationExecution,
  });
  return checks;
}

function probeEffects(
  dependencies: RunsDependencies & Pick<EffectDependencies, 'verificationHandoff' | 'runUnitFinal'>,
  lessons: RunLessons,
  engine: RunEngine,
  states: RunStates,
  verificationChanged: (state: import('../types/index.ts').RunState) => void,
) {
  const probeStore = new ProbeFiles(join(dependencies.stateDirectory, 'probes'));
  const effects = new RunEffects({
    ...dependencies,
    escalationProjectEnabled: (repository) =>
      dependencies.registry.entry(repository)?.enabled !== false,
    lessons,
    context: engine,
    verificationChanged,
    verifyProbeInput: (state, materialized) =>
      verifyPhysicalProbeInput(state, probeStore, states, dependencies, materialized),
  });
  return { effects, probeStore };
}

function createVerification(
  dependencies: RunsDependencies,
  states: RunStates,
  busy: (id: string, group: string) => boolean,
) {
  const engine = createEngine(
    dependencies,
    states,
    async (state, event) => handoff.prepare(state, event) ?? verification.prepare(state, event),
  );
  const guards = guardVerificationReports(
    dependencies.verificationInputs,
    dependencies.verificationExecution,
    busy,
  );
  const verificationDependencies = {
    engine,
    states,
    now: dependencies.now,
    logs: dependencies.verificationLogs,
    inputs: guards.inputs,
  };
  const verification = new RunVerificationService(verificationDependencies);
  const handoff = new RunVerificationHandoff(verificationDependencies);
  return { engine, verification, handoff, execution: guards.execution };
}

/** The stored runs without the engine: what the maintenance of the state directory reads. */
export function createRunArchive(database: Database): RunArchive {
  const runs = new RunRepository(database);
  return new RunArchive(runs, new FinishedRunRepository(database, runs));
}
