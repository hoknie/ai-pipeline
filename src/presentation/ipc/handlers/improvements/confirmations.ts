import { randomUUID } from 'node:crypto';
import { conflict, appError } from '../../../../platform/errors/index.ts';
import type { ImprovementDecisionRequest } from '../../contract/index.ts';
import type { IpcContext } from '../types.ts';
import type {
  DecisionPreview,
  DecisionConfirmation,
} from '../../../../feature/improvements/types/index.ts';

type Confirmation = DecisionConfirmation;
const confirmations = new WeakMap<object, Map<string, Confirmation>>();
const TTL = 5 * 60_000;

function store(context: IpcContext): Map<string, Confirmation> {
  let entries = confirmations.get(context.services);
  if (!entries) confirmations.set(context.services, (entries = new Map()));
  for (const [id, entry] of entries)
    if (entry.expiresAt <= context.services.now()) entries.delete(id);
  return entries;
}

/** Pending requests are non-authoritative: only the later live browser session can consent. */
export function requestConfirmation(
  request: ImprovementDecisionRequest,
  preview: DecisionPreview,
  context: IpcContext,
) {
  const entries = store(context);
  const durable = context.services.improvementDecisionContexts.confirmations;
  durable?.pruneConfirmations(context.services.now());
  if ((durable?.confirmationCount() ?? entries.size) >= 1000)
    throw conflict('improvements.confirmations', 'Too many pending confirmations');
  const confirmationId = randomUUID();
  const expiresAt = context.services.now() + TTL;
  const value = {
    request: structuredClone(request),
    preview: structuredClone(preview),
    subject: context.actor.kind === 'user' ? context.actor.user.id : null,
    expiresAt,
  };
  if (durable) durable.saveConfirmation(confirmationId, value);
  else entries.set(confirmationId, value);
  return {
    status: 'confirmation_required' as const,
    request,
    confirmationId,
    expiresAt,
    confirmationPath: `/?improvementConfirmation=${encodeURIComponent(confirmationId)}`,
  };
}

export function pendingConfirmation(id: string, context: IpcContext): Confirmation {
  const pending =
    context.services.improvementDecisionContexts.confirmations?.confirmation(id) ??
    store(context).get(id);
  if (!pending || pending.expiresAt <= context.services.now())
    throw conflict('improvements.confirmation', 'Confirmation expired; request a new preview');
  if (
    pending.subject !== null &&
    (context.actor.kind !== 'user' || pending.subject !== context.actor.user.id)
  ) {
    throw appError(
      'forbidden',
      'improvements.confirmation',
      'Confirmation belongs to another user',
    );
  }
  return pending;
}

export function consumeConfirmation(id: string, context: IpcContext): void {
  store(context).delete(id);
}
