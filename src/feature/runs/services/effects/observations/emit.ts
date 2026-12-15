import type { AgentObservation, ObservationCapabilities } from '../../../../agents/types/index.ts';
import { findGroup, type RunState, type Attempt } from '../../../types/index.ts';
import type { EffectDependencies, EffectContext, AttemptKey } from '../context.ts';
import { allGroups } from '../../../types/index.ts';
import { observationBuffer } from './buffer.ts';
type Dependencies = Pick<EffectDependencies, 'observationClock'> & {
  context: Pick<EffectContext, 'serial' | 'apply'>;
};

/** Capture reception time BEFORE enqueueing, not when serial eventually processes it. */
const emitters = new WeakMap<Attempt, ReturnType<typeof makeEmitter>>();
const dequeued = new WeakSet<RunState>();

export function observationEmitter(deps: Dependencies, state: RunState, key: AttemptKey) {
  const attempt = findGroup(state, key.group)?.attempts.find((a) => a.seq === key.seq);
  if (!attempt) return makeEmitter(deps, state, key);
  let emitter = emitters.get(attempt);
  if (!emitter) {
    emitter = makeEmitter(deps, state, key);
    emitters.set(attempt, emitter);
  }
  return emitter;
}

function makeEmitter(deps: Dependencies, state: RunState, key: AttemptKey) {
  const clock = deps.observationClock;
  const saved = findGroup(state, key.group)?.attempts.find((a) => a.seq === key.seq)?.observations;
  let ordinal = saved?.epoch === clock?.epoch ? (saved?.watermark.daemon ?? 0) : 0;
  const enqueue = observationBuffer(deps.context, state, key);
  const send = (
    fact: AgentObservation,
    capabilities?: ObservationCapabilities,
    time?: { epoch: string; at: number | null },
  ) => {
    if (!state.run.progressObservations || !clock) return;
    const stamp = { epoch: time?.epoch ?? clock.epoch, at: time ? time.at : clock.now(), fact };
    enqueue(stamp, capabilities);
  };
  const enqueued = state.run.progressObservations?.enqueued;
  if (
    !saved &&
    enqueued &&
    !dequeued.has(state) &&
    !allGroups(state).some((g) =>
      g.attempts.some((a) => a.observations?.events.some((e) => e.kind === 'queue')),
    )
  ) {
    dequeued.add(state);
    send(
      { v: 1, parser: 1, source: 'daemon', ordinal: ++ordinal, kind: 'queue', boundary: 'begin' },
      undefined,
      enqueued,
    );
    send({ v: 1, parser: 1, source: 'daemon', ordinal: ++ordinal, kind: 'queue', boundary: 'end' });
  }
  return {
    send,
    boundary(
      kind: AgentObservation['kind'],
      boundary: AgentObservation['boundary'],
      span?: number,
      capabilities?: ObservationCapabilities,
      at?: number | null,
    ) {
      send(
        {
          v: 1,
          parser: 1,
          source: 'daemon',
          ordinal: ++ordinal,
          kind,
          boundary,
          ...(span === undefined ? {} : { span }),
        },
        capabilities,
        at === undefined ? undefined : { epoch: clock?.epoch ?? 'unknown-clock', at },
      );
    },
  };
}
