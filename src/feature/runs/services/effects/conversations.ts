import { rmSync } from 'node:fs';
import { join } from 'node:path';

import { conversationName } from '../../../agents/types/index.ts';
import type { Runtime as RuntimeName } from '../../../swarm-config/types/index.ts';
import { attemptDirectory } from '../../../../platform/git/index.ts';
import { expandMcpServers } from '../../../agents/types/index.ts';
import type { McpServer, Specialist } from '../../../swarm-config/types/index.ts';
import type { RemoteMcpPort } from '../../ports/index.ts';
import {
  SPLIT_GROUP,
  findGroup,
  isRepairGroup,
  specialistOfStep,
  stepsOf,
  type Attempt,
  type Group,
  type RunState,
  type UnitScope,
} from '../../types/index.ts';

import type { EffectDependencies } from './context.ts';
import { failBeforeSpawn, waitingToSpawn } from './conversations/before-spawn.ts';
import { workspaceOf } from './worktrees.ts';
import { preservedHistory } from './conversations/history.ts';

/**
 * The private state of the conversation of an attempt: the folder of its group, then the step, the
 * generation and the runtime. Null for an attempt of a runtime without a conversation.
 */
export function conversationFolder(
  state: RunState,
  group: string,
  attempt: Attempt,
): string | null {
  if (attempt.generation === null) return null;
  const name = conversationName(attempt.stepId, attempt.generation, attempt.runtime as RuntimeName);
  const anyAttempt = attemptDirectory(workspaceOf(state), state.run.id, group, attempt.seq);
  return join(anyAttempt, '..', 'conversations', name);
}

/** Removes every conversation of a merged group. */
export function purgeGroupConversations(state: RunState, groupSlug: string): void {
  const group = findGroup(state, groupSlug);
  if (group?.status !== 'merged') return;
  purgeConversations(state, groupSlug);
}

/**
 * Removes the private state of a conversation that cannot resume any more: a step that ended with
 * `done` or `rejected` (a review keeps it), and every conversation of a merged group (a failed or
 * cancelled group may be retried). A conversation that waits for a person, a limit or a restart of
 * the daemon is kept.
 */
export function purgeConversations(state: RunState, groupSlug: string, _seq?: number): void {
  const group = findGroup(state, groupSlug);
  if (!group) return;
  const reachable = new Set(
    group.attempts
      .filter((item) => reachableConversation(state, group, item))
      .map((item) => conversationFolder(state, groupSlug, item)),
  );
  const folders = new Set(group.attempts.map((item) => conversationFolder(state, groupSlug, item)));
  for (const folder of folders) {
    if (!folder || reachable.has(folder)) continue;
    // A transient filesystem failure is retried on the next transition or daemon recovery.
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch {
      /* keep the attempt reference */
    }
  }
}

/** Reachability belongs to generations: an older attempt may share the current one's home. */
function reachableConversation(state: RunState, group: Group, item: Attempt): boolean {
  // Logical cancellation/timeout is not the process exit: the CLI may still write its home.
  if (item.awaitingExit || item.status === 'running') return true;
  if (state.run.cleanedAt !== null) return false;
  if (group.status === 'merged') return false;
  if (group.attempts.findLast((candidate) => candidate.stepId === item.stepId) !== item)
    return false;
  const steps = stepsOf(state.run, group);
  const step = steps.find((candidate) => candidate.id === item.stepId);
  if (!step || specialistOfStep(state.run, group, step)?.slug !== item.specialist) return false;
  if (
    group.status === 'queued' &&
    group.pending?.stepIndex === item.stepIndex &&
    !group.pending.resume &&
    !group.pending.managedResume
  )
    return false;
  const reviewer = steps.find(
    (candidate) =>
      candidate.onReject?.review &&
      (candidate.id === item.stepId || candidate.onReject.goto === item.stepId),
  );
  if (reviewer) {
    const lastReview = group.attempts.findLast((candidate) => candidate.stepId === reviewer.id);
    const accepted =
      lastReview?.status === 'finished' &&
      lastReview.report?.verdict === 'done' &&
      (group.status === 'merging' || (group.pending?.stepIndex ?? -1) > steps.indexOf(reviewer));
    return !accepted;
  }
  return (
    item.input.humanReview === true ||
    item.status !== 'finished' ||
    !['done', 'rejected'].includes(item.report?.verdict ?? '')
  );
}

/** A missing private history never receives the compact handoff of a verified continuation. */
export function unavailableConversation(
  prepared: Pick<import('./context.ts').Prepared, 'state' | 'group' | 'attempt' | 'runtime'>,
): boolean {
  const { state, group, attempt, runtime } = prepared;
  const folder = conversationFolder(state, group.slug, attempt);
  return (
    attempt.input.review !== undefined &&
    attempt.resumeSession !== null &&
    attempt.generation !== null &&
    (!folder ||
      !preservedHistory(
        runtime,
        folder,
        attempt.resumeSession,
        group.attempts.findLast(
          (previous) =>
            previous.seq < attempt.seq &&
            previous.stepId === attempt.stepId &&
            previous.generation === attempt.generation,
        )?.seq,
      ))
  );
}

export async function ensureConversation(
  context: EffectDependencies['context'],
  prepared: Pick<
    import('./context.ts').Prepared,
    'state' | 'group' | 'attempt' | 'runtime' | 'key'
  >,
): Promise<void> {
  if (!unavailableConversation(prepared)) return;
  await context.apply(prepared.state, {
    kind: 'conversation_unavailable',
    group: prepared.key.group,
    seq: prepared.key.seq,
  });
}

/** The specialist as the attempt runs it: the runtime, model and variant the chain chose. */
export function effectiveSpecialist(specialist: Specialist, attempt: Attempt): Specialist {
  return {
    ...specialist,
    runtime: attempt.runtime as Specialist['runtime'],
    model: attempt.model,
    variant: attempt.variant,
    reasoningEffort: attempt.reasoningEffort,
  };
}

/** The command of the worker MCP server of one attempt; its token is valid for this attempt only. */
export function workerCommand(
  entry: string[],
  token: string,
  socket: string,
  group: Group,
  specialist: Specialist,
): string[] {
  return [
    ...entry,
    'mcp',
    '--worker',
    token,
    '--socket',
    socket,
    ...(group.slug === SPLIT_GROUP ? ['--split'] : []),
    ...(specialist.queue === true ? ['--queue'] : []),
    ...(isRepairGroup(group) ? ['--repair'] : []),
  ];
}

/**
 * The servers that go through a connection become ordinary stdio servers of the agent: the bridge
 * of this attempt (`aip mcp --remote <name>`), which knows the token of the attempt and nothing of
 * the connection. The servers with a command stay as they are.
 */
export function bridgedServers(
  servers: Readonly<Record<string, McpServer>>,
  entry: string[],
  token: string,
  socket: string,
  singleUnit?: UnitScope,
): Record<string, McpServer> {
  return Object.fromEntries(
    Object.entries(servers).map(([name, server]) => [
      name,
      server.connection === undefined
        ? server
        : {
            command: entry[0] ?? 'aip',
            args: [
              ...entry.slice(1),
              'mcp',
              '--remote',
              name,
              '--worker',
              token,
              '--socket',
              socket,
              ...(singleUnit ? ['--single-unit', JSON.stringify(singleUnit)] : []),
            ],
            env: {},
          },
    ]),
  );
}

/** The specialist with its connection servers replaced by the bridge of the attempt. */
export function withBridges(
  specialist: Specialist,
  entry: string[],
  token: string,
  socket: string,
  singleUnit?: UnitScope,
): Specialist {
  if (specialist.mcp === undefined) return specialist;
  return { ...specialist, mcp: bridgedServers(specialist.mcp, entry, token, socket, singleUnit) };
}

/**
 * The refusal to start for a server whose connection does not serve the project, or null. The
 * text names the server and the connection, never a secret.
 */
export function unavailableConnection(
  port: RemoteMcpPort,
  project: string,
  servers: Readonly<Record<string, McpServer>>,
): string | null {
  for (const [name, server] of Object.entries(servers)) {
    if (server.connection === undefined) continue;
    const found = port.resolve(project, server.connection);
    if (found.ok) continue;
    return found.reason === 'disabled'
      ? `MCP server ${name}: connection ${server.connection} is disabled`
      : `MCP server ${name}: connection ${server.connection} is not available for this project`;
  }
  return null;
}

/**
 * The specialist with `${NAME}` of its MCP servers replaced and every connection checked, or the
 * reason the attempt cannot start. The snapshot of the run keeps the text: this is the only place.
 */
export function connectedSpecialist(
  port: RemoteMcpPort,
  project: string,
  specialist: Specialist,
  variables: Readonly<Record<string, string | undefined>>,
): { specialist: Specialist } | { error: string } {
  if (specialist.mcp === undefined) return { specialist };
  const expanded = expandMcpServers(specialist.mcp, variables);
  if (!expanded.ok) return { error: expanded.error };
  const refused = unavailableConnection(port, project, expanded.servers);
  return refused === null
    ? { specialist: { ...specialist, mcp: expanded.servers } }
    : { error: refused };
}

/**
 * The servers of a specialist that go through a connection: where the registry may name the
 * project of the run.
 */
export function connectionServers(
  specialist: Specialist,
): { server: string; connection: string }[] {
  return Object.entries(specialist.mcp ?? {}).flatMap(([server, one]) =>
    one.connection === undefined ? [] : [{ server, connection: one.connection }],
  );
}

/**
 * The project of the service registry the run's project is linked to. The wait is bounded and a
 * failure or a silence is null. Runs outside the queue of the engine.
 */
export async function lookupRegistryProject(
  dependencies: Pick<EffectDependencies, 'registryProject' | 'timings'>,
  repository: string,
  servers: { server: string; connection: string }[],
): Promise<Awaited<ReturnType<EffectDependencies['registryProject']['projectFor']>>> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      dependencies.registryProject.projectFor(repository, servers),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), dependencies.timings.registryProjectMs);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The servers through a connection of an attempt that has not been told its project yet. */
function registryServers(
  state: RunState,
  slug: string,
  seq: number,
): { server: string; connection: string }[] {
  const group = findGroup(state, slug);
  const attempt = group?.attempts.find((candidate) => candidate.seq === seq);
  if (!group || !attempt || attempt.runtime === 'command') return [];
  if (attempt.input.registryProject !== undefined) return [];
  const step = stepsOf(state.run, group)[attempt.stepIndex];
  const specialist = specialistOfStep(state.run, group, step ?? { specialist: attempt.specialist });
  return specialist ? connectionServers(specialist) : [];
}

/**
 * Starts an attempt through `startNow`. When a server of its specialist goes through a connection
 * and the input has no registry project yet, the wait for the registry happens outside the queue:
 * the queue moves on and the attempt continues in it once the answer (or the timeout) is there.
 */
export async function startWithRegistryProject(
  dependencies: Pick<EffectDependencies, 'context' | 'registryProject' | 'timings'>,
  state: RunState,
  slug: string,
  seq: number,
  startNow: () => Promise<void>,
): Promise<void> {
  const servers = registryServers(state, slug, seq);
  if (servers.length === 0) return startNow();
  const { context } = dependencies;
  void lookupRegistryProject(dependencies, state.run.repository, servers)
    .then((answer) =>
      context.stopping
        ? undefined
        : context.serial(async () => {
            if (!(await waitingToSpawn(context, state, { run: state.run.id, group: slug, seq })))
              return;
            try {
              if (answer !== null) {
                await context.apply(state, {
                  kind: 'registry_project_resolved',
                  group: slug,
                  seq,
                  registryProject: answer,
                });
              }
              await startNow();
            } catch (error) {
              const current = findGroup(state, slug)?.attempts.find((item) => item.seq === seq);
              if (current?.status !== 'running') return;
              await failBeforeSpawn(context, state, slug, seq, error);
            }
          }),
    )
    .catch(() => undefined);
  return undefined;
}
