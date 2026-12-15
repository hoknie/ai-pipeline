import type { EffectDependencies, Prepared } from '../context.ts';
import { conversationFolder } from '../conversations.ts';
import { preservedHistory } from './history.ts';
import { implementationConversation, preservedProvenance } from './provenance.ts';

type ConversationAttempt = Pick<Prepared, 'state' | 'group' | 'attempt' | 'runtime'>;

/** A missing private history never receives the compact handoff of a verified continuation. */
export function unavailableConversation(prepared: ConversationAttempt): boolean {
  const { state, group, attempt, runtime } = prepared;
  const folder = conversationFolder(state, group.slug, attempt);
  return (
    (attempt.input.review !== undefined || implementationConversation(prepared)) &&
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
  prepared: ConversationAttempt &
    Pick<Prepared, 'key' | 'runtimeSettings' | 'environment'> &
    Partial<Pick<Prepared, 'specialist'>>,
  dependencies?: EffectDependencies,
): Promise<void> {
  const { state, group, attempt, key, specialist } = prepared;
  const implementation = implementationConversation(prepared);
  const folder = conversationFolder(state, group.slug, attempt);
  const incompatible =
    implementation &&
    attempt.resumeSession !== null &&
    (!dependencies ||
      !specialist ||
      !folder ||
      !preservedProvenance(dependencies, { ...prepared, specialist }, folder));
  if (!unavailableConversation(prepared) && !incompatible) return;
  await context.apply(state, {
    kind: 'conversation_unavailable',
    group: key.group,
    seq: key.seq,
    ...(implementation
      ? {
          reason: incompatible
            ? 'assignment_or_permissions_changed'
            : 'history_missing_or_truncated',
        }
      : {}),
  });
}
