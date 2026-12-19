import {
  findGroup,
  type RunState,
  type ObservationsView,
} from '../../../../feature/runs/types/index.ts';
import { rejected } from '../../../../platform/errors/index.ts';
import { observationReferences } from './references.ts';
import { escalationSource, escalationView } from './escalation.ts';

/** Read-only projection; never backfills from logs or starts an effect. */
export function observationsView(
  state: RunState,
  slug: string,
  seq?: number,
  step?: string,
): ObservationsView {
  const group = findGroup(state, slug);
  if (!group) throw rejected('observation scope not found');
  const attempt =
    seq === undefined
      ? group.attempts.findLast((a) => step === undefined || a.stepId === step)
      : group.attempts.find((a) => a.seq === seq && (step === undefined || a.stepId === step));
  if (seq !== undefined && !attempt) throw rejected('observation scope not found');
  const enabled = state.run.progressObservations?.v === 1;
  const policy = state.run.implementationProgress;
  const observations =
    enabled && attempt?.observations ? structuredClone(attempt.observations) : null;
  const source =
    enabled && policy?.mode === 'enforce' && state.run.unitEscalation && attempt
      ? escalationSource(group, attempt)
      : undefined;
  const decision =
    enabled && policy?.v === 1 && policy.mode !== 'off' && (source ?? attempt)?.progressDecision;
  const publicDecision = decision ? structuredClone(decision) : undefined;
  if (publicDecision?.escalation) {
    // A saved authorization can contain command patterns. It is not observation telemetry.
    delete publicDecision.escalation.authority;
    delete publicDecision.escalation.route;
  }
  const escalation = source && escalationView(group, source);
  const unknownFields = ['inference', 'network', 'compaction_advisory'];
  if (observations?.durations.inference !== undefined)
    unknownFields.splice(unknownFields.indexOf('inference'), 1);
  if (observations?.durations.network !== undefined)
    unknownFields.splice(unknownFields.indexOf('network'), 1);
  if (!observations?.capabilities?.tools) unknownFields.push('tools');
  for (const kind of ['queue', 'prepare', 'process', 'check', 'wait'] as const)
    if (observations?.durations[kind] === undefined) unknownFields.push(kind);
  if (observations?.open.length) unknownFields.push('open_spans');
  if (observations?.coverage === 'partial') unknownFields.push('coverage');
  for (const kind of [
    'read',
    'write',
    'input_tokens',
    'output_tokens',
    'diff_bytes',
    'context_full',
    'context_delta',
    'compaction',
  ] as const)
    if (observations?.activity[kind] === undefined) unknownFields.push(kind);
  if (observations?.activity.compaction !== undefined)
    unknownFields.splice(unknownFields.indexOf('compaction_advisory'), 1);
  return {
    v: 1,
    runId: state.run.id,
    group: slug,
    attempt: attempt?.seq ?? null,
    status: !enabled ? 'off' : observations ? 'observed' : 'empty',
    observations,
    ...(escalation ? { escalation } : {}),
    ...(publicDecision ? { decision: publicDecision } : {}),
    unknownFields,
    references: observationReferences(
      state,
      slug,
      attempt?.seq ?? null,
      observations?.progress ?? [],
      decision ? decision.refs : [],
    ),
  };
}
