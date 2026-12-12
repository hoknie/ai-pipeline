import { randomBytes } from 'node:crypto';
import { rejected } from '../../../platform/errors/index.ts';
import { workerHistoryPage } from './history/worker-page.ts';
import type { WorkerHistorySource } from '../types/history/worker-page.ts';
import { readLines, readTail, readTimes, timesPath } from '../../agents/services/index.ts';
import type { AgentsService } from '../../agents/services/index.ts';
import type { AgentTranscript, TranscriptEntry } from '../../agents/types/index.ts';
import {
  findGroup,
  assertUnitScope,
  limitHolds,
  parseRunReference,
  specialistOfStep,
  stepsOf,
  type Group,
  type RunState,
  type UnitScope,
} from '../types/index.ts';

import type { RunEffects } from './effects/effects.ts';
import type { RunStates } from './states.ts';

/** A group with what the panel shows next to it: its tree and the tail of its last log. */
export interface GroupDetails {
  state: RunState;
  group: Group;
  worktree: string;
  log: { seq: number; lines: string[] } | null;
  /** Only the owning worker may read the new unit area; legacy overview stays shared. */
  unitVisible?: boolean;
}

/** A run a specialist reads: its state, the tasks of its groups and one group in detail. */
export interface WorkerRunRead {
  state: RunState;
  tasks: { slug: string; title: string; task: string }[];
  group: GroupDetails | null;
}

/** Reads of a run that need the files of its attempts. */
export class RunReads {
  private readonly historySecret = randomBytes(32);
  private readonly dependencies: {
    states: RunStates;
    effects: RunEffects;
    agents: AgentsService;
    persistedIds?: () => string[];
    persistedLogRefs?: () => string[];
  };

  constructor(dependencies: {
    states: RunStates;
    effects: RunEffects;
    agents: AgentsService;
    persistedIds?: () => string[];
    persistedLogRefs?: () => string[];
  }) {
    this.dependencies = dependencies;
  }

  persistedIds(): string[] {
    if (!this.dependencies.persistedIds) throw new Error('persisted run reader is not configured');
    return this.dependencies.persistedIds();
  }

  persistedLogRefs(): string[] {
    if (!this.dependencies.persistedLogRefs)
      throw new Error('persisted log reader is not configured');
    return this.dependencies.persistedLogRefs();
  }

  /** The group of the run; throws when there is none. */
  groupOf(runId: string, slug: string): { state: RunState; group: Group } {
    const state = this.dependencies.states.get(runId);
    const group = findGroup(state, slug);
    if (!group) throw rejected(`unknown group \`${slug}\` in run ${runId}`);
    return { state, group };
  }

  group(runId: string, slug: string, tailLines = 40): GroupDetails {
    const { state, group } = this.groupOf(runId, slug);
    const { effects } = this.dependencies;
    const last = group.attempts.at(-1);
    const log = last
      ? { seq: last.seq, lines: readTail(effects.logPath(state, group.slug, last.seq), tailLines) }
      : null;
    return { state, group, worktree: effects.worktreePath(state, group), log };
  }

  /**
   * `mcp_remote_forward`: the project and the connection behind a server of the running attempt of
   * this token. The server must be in the final set of servers of the specialist of the attempt.
   */
  remoteServer(
    token: string,
    server: string,
    singleUnit?: UnitScope,
  ):
    | { ok: true; project: string; connection: string }
    | { ok: false; code: 'attempt_finished' | 'server_not_allowed' } {
    const { states, effects } = this.dependencies;
    const key = effects.attemptFor(token);
    const state = key ? states.lookup(key.run) : undefined;
    const group = key && state ? findGroup(state, key.group) : undefined;
    const attempt = key && group ? group.attempts.find((one) => one.seq === key.seq) : undefined;
    if (!state || !group || !attempt || attempt.status !== 'running') {
      return { ok: false, code: 'attempt_finished' };
    }
    try {
      assertUnitScope(state, group, attempt, singleUnit);
    } catch {
      return { ok: false, code: 'attempt_finished' };
    }
    const step = stepsOf(state.run, group)[attempt.stepIndex];
    const specialist = specialistOfStep(
      state.run,
      group,
      step ?? { specialist: attempt.specialist },
    );
    const connection = specialist?.mcp?.[server]?.connection;
    if (connection === undefined) return { ok: false, code: 'server_not_allowed' };
    return { ok: true, project: state.run.repository, connection };
  }

  /**
   * `worker_run_show`: a running attempt reads a run of its own repository, named by id, task
   * number or panel link; `group` (or the group of the link) adds the details of that group.
   */
  forWorker(params: {
    token: string;
    run: string;
    group?: string | undefined;
    tailLines?: number | undefined;
  }): WorkerRunRead {
    const { states, effects } = this.dependencies;
    const key = effects.attemptFor(params.token);
    const own = key ? states.lookup(key.run) : undefined;
    const attempt = key
      ? own && findGroup(own, key.group)?.attempts.find((candidate) => candidate.seq === key.seq)
      : undefined;
    if (!key || !own || attempt?.status !== 'running')
      throw rejected('unknown or expired report token');
    const reference = parseRunReference(params.run);
    if (!reference) {
      throw rejected(`\`${params.run}\` is not a run id, a task number or a link to a run`);
    }
    const repository = own.run.repository;
    let id: string;
    if (reference.kind === 'number') {
      const found = states.metadata({ repository, number: reference.number });
      if (found === null) throw rejected(`unknown task #${reference.number} in this repository`);
      id = found.id;
    } else {
      id = reference.id;
    }
    const state = states.get(id);
    if (state.run.repository !== repository) {
      throw rejected(`run ${id} belongs to another repository`);
    }
    const slug = params.group ?? (reference.kind === 'id' ? reference.group : null);
    return {
      state,
      tasks: state.groups.map(({ slug, title, task }) => ({ slug, title, task })),
      group:
        slug === null
          ? null
          : {
              ...this.group(id, slug, params.tailLines),
              unitVisible: id === key.run && slug === key.group,
            },
    };
  }

  historyForWorker(params: {
    token: string;
    run: string;
    group?: string | undefined;
    pageBytes?: number | undefined;
    cursor?: string | undefined;
    source?: WorkerHistorySource | undefined;
  }) {
    const read = this.forWorker(params);
    const key = this.dependencies.effects.attemptFor(params.token);
    const group = read.group?.group.slug ?? key?.group;
    if (!key || read.state.run.id !== key.run || group !== key.group) {
      throw rejected('history pages are restricted to the worker run/group');
    }
    return workerHistoryPage(read.state, group, params, this.historySecret);
  }

  /** The moment each provider's usage-limit hold lifts (keys `provider:<slug>`), by slug. */
  providerHolds(now: number): Map<string, number> {
    const holds = new Map<string, number>();
    for (const [key, until] of limitHolds(this.dependencies.states.all(), now)) {
      if (key.startsWith('provider:')) holds.set(key.slice('provider:'.length), until);
    }
    return holds;
  }

  /** The readable entries of an attempt log, from line `after` on. */
  transcript(params: {
    runId: string;
    group: string;
    seq?: number | undefined;
    after?: number | undefined;
  }): AgentTranscript {
    const { state, group } = this.groupOf(params.runId, params.group);
    const attempt =
      params.seq === undefined
        ? group.attempts.at(-1)
        : group.attempts.find((candidate) => candidate.seq === params.seq);
    if (params.seq !== undefined && !attempt) {
      throw rejected(`unknown attempt ${params.seq} of group \`${params.group}\``);
    }
    const base = { runId: state.run.id, group: group.slug };
    if (!attempt) return { ...base, seq: null, cursor: 0, running: false, entries: [] };
    const logPath = this.dependencies.effects.logPath(state, group.slug, attempt.seq);
    const after = params.after ?? 0;
    const { lines, cursor } = readLines(logPath, after);
    const moments = readTimes(timesPath(logPath));
    const times = lines.map((_, index) => moments.get(after + index) ?? null);
    const entries: TranscriptEntry[] =
      attempt.runtime === 'command'
        ? lines.flatMap((text, index): TranscriptEntry[] =>
            text === '' ? [] : [{ kind: 'raw', text, at: times[index] ?? null }],
          )
        : this.dependencies.agents.runtimeFor(attempt.runtime).transcript(lines, times);
    const verdict = attempt.report?.verdict ?? null;
    for (const entry of entries) if (entry.kind === 'result') entry.verdict = verdict;
    return { ...base, seq: attempt.seq, cursor, running: attempt.status === 'running', entries };
  }
}
