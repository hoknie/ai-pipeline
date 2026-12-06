import { rejected } from '../../../../platform/errors/index.ts';
import { findGroup } from '../../types/index.ts';
import type { RunEffects } from '../effects/effects.ts';
import type { RunStates } from '../states.ts';

export function activeCheckWorker(states: RunStates, effects: RunEffects, token: string) {
  const key = effects.attemptFor(token);
  const state = key ? states.lookup(key.run) : undefined;
  const group = key && state ? findGroup(state, key.group) : undefined;
  const attempt = group?.attempts.at(-1);
  if (
    !key ||
    !state ||
    !group ||
    !attempt ||
    attempt.seq !== key.seq ||
    attempt.status !== 'running' ||
    group.status !== 'running'
  )
    throw rejected('unknown or expired check worker token');
  return { state, group, attempt };
}

export function workerCheckReceipt(
  states: RunStates,
  effects: RunEffects,
  token: string,
  id: string,
) {
  const context = activeCheckWorker(states, effects, token);
  const receipt = context.state.verificationReceipts?.find((r) => r.id === id);
  if (
    !receipt ||
    receipt.runId !== context.state.run.id ||
    receipt.groupId !== context.group.slug ||
    !(
      (receipt.attemptSeq === context.attempt.seq &&
        receipt.generation === context.attempt.generation) ||
      (context.state.run.continuationEnvelope?.version === 1 &&
        receipt.attemptSeq < context.attempt.seq)
    )
  )
    throw rejected('unknown or foreign check receipt');
  return { ...context, receipt };
}
