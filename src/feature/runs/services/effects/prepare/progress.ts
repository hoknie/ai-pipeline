import type { Specialist } from '../../../../swarm-config/types/index.ts';
import type { RunState } from '../../../types/index.ts';
import type { AttemptKey, EffectDependencies, Prepared } from '../context.ts';
import { connectedSpecialist } from '../conversations.ts';

/** The specialist ready to start (servers expanded, connections checked); null when refused. */
export async function withServers(
  dependencies: EffectDependencies,
  state: RunState,
  key: AttemptKey,
  runtimeName: string,
  specialist: Specialist,
  settings: Readonly<Record<string, { env: Readonly<Record<string, string>> }>>,
): Promise<Specialist | null> {
  const variables = { ...dependencies.environment, ...settings[runtimeName]?.env };
  const result = connectedSpecialist(
    dependencies.remoteMcp,
    state.run.repository,
    specialist,
    variables,
  );
  if ('specialist' in result) return result.specialist;
  await dependencies.context.apply(state, {
    kind: 'attempt_exited',
    group: key.group,
    seq: key.seq,
    exit: {
      sessionId: null,
      usage: null,
      failure: { kind: 'spawn', message: result.error },
      outsideChanges: [],
    },
  });
  return null;
}

/** Checkpoints are launch-only context; their bytes remain in artifact storage. */
export async function loadCheckpoint(
  dependencies: EffectDependencies,
  prepared: Prepared,
): Promise<void> {
  try {
    const note = await dependencies.checkpoints?.checkpoint({
      runId: prepared.state.run.id,
      group: prepared.key.group,
      step: prepared.attempt.stepId,
      specialist: prepared.attempt.specialist,
      beforeSeq: prepared.key.seq,
    });
    const author = prepared.group.attempts.find((attempt) => attempt.seq === note?.seq);
    prepared.checkpoint =
      note && author
        ? {
            ...note,
            specialist: author.specialist,
            at: note.at ?? author.finishedAt ?? author.startedAt,
            ageMs: Math.max(
              0,
              dependencies.now() - (note.at ?? author.finishedAt ?? author.startedAt),
            ),
          }
        : undefined;
  } catch {
    // An optional artifact may have been cleaned up or become unreadable. It cannot erase facts.
    prepared.checkpoint = undefined;
  }
}

/** Queue and persist the session immediately, before a timeout can discard the exit metadata. */
export function saveSession(
  dependencies: EffectDependencies,
  state: RunState,
  key: AttemptKey,
  sessionId: string,
): void {
  void dependencies.context.serial(() =>
    dependencies.context.apply(state, {
      kind: 'attempt_session',
      group: key.group,
      seq: key.seq,
      sessionId,
    }),
  );
}
