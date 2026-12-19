import type { EffectDependencies, Prepared } from '../context.ts';
import { observationEmitter } from './emit.ts';
import { launchInput } from '../prepare/continuation.ts';
import { failedPreparation } from './preparation.ts';
export { prepareObservation, failedPreparation } from './preparation.ts';

export function launchObservations(
  deps: EffectDependencies,
  prepared: Prepared,
  directory?: string | null,
) {
  const enabled = prepared.state.run.progressObservations?.v === 1;
  const parser =
    directory && prepared.runtime.name === 'opencode'
      ? prepared.runtime.createParser(enabled, directory)
      : prepared.runtime.createParser(enabled);
  if (!enabled) return { parser };
  const observed = observationEmitter(deps, prepared.state, prepared.key);
  failedPreparation(
    deps,
    prepared.state,
    prepared.key,
    parser.observationCapabilities ?? {
      tools: false,
      output: true,
      usage: false,
      compaction: false,
      inference: false,
      network: false,
    },
  );
  const mode = launchInput(prepared).continuationEnvelope?.provenance.mode;
  if (mode) observed.boundary(mode === 'full' ? 'context_full' : 'context_delta', 'point');
  return {
    parser,
    onObservation: (fact: import('../../../../agents/types/index.ts').AgentObservation) =>
      observed.send(fact, parser.observationCapabilities),
    onLifecycle: (kind: 'process' | 'output' | 'stop', boundary: 'begin' | 'end' | 'point') =>
      observed.boundary(kind, boundary),
  };
}
