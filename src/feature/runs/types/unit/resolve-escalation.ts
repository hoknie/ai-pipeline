import {
  PERMISSIONS,
  findSpecialist,
  type ResolvedConfig,
  type Specialist,
} from '../../../swarm-config/types/index.ts';
import type { Run } from '../run.ts';
import type { Group } from '../group.ts';
import type { SelectedRuntime } from '../chains/chain-select.ts';
import { escalationRoute, type EscalationSelection } from './escalation-route.ts';

export type EscalationAssignment = { specialist: Specialist; choice: SelectedRuntime };
type Resolution = EscalationAssignment | { reason: string };

export function pendingEscalation(run: Run, group: Group): Resolution | null {
  const marker = group.pending?.progressRecovery;
  if (!run.unitEscalation || !marker) return null;
  const decision = group.attempts.find((a) => a.seq === marker.sourceSeq)?.progressDecision;
  const index = decision?.escalation?.candidateIndex;
  if (
    !decision ||
    decision.id !== marker.decisionId ||
    index === undefined ||
    !decision.escalation?.route
  )
    return { reason: 'Unit escalation has no matching reservation' };
  return resolveUnitEscalation(run, index, run.config, { exact: decision.escalation?.route });
}

/** Every source can only narrow the profile. Never try to translate shell glob dialects. */
function bounded(candidate: Specialist, limits: Specialist[]): Specialist {
  const profiles = [candidate, ...limits];
  const shell = profiles.filter((s) => s.permissions !== 'full');
  const permissions =
    PERMISSIONS[Math.min(1, ...profiles.map((s) => PERMISSIONS.indexOf(s.permissions)))]!;
  const allowCommands =
    permissions === 'read'
      ? []
      : (shell[0]?.allowCommands ?? []).filter((pattern) =>
          shell.every((s) => s.allowCommands.includes(pattern)),
        );
  return {
    ...candidate,
    permissions,
    allowCommands,
    tools: [],
    skills: [],
    mcp: {},
    mcpServers: [],
    queue: false,
    timeoutSeconds: Math.min(...profiles.map((s) => s.timeoutSeconds)),
    max: profiles.reduce<number | null>(
      (n, s) => (s.max === null ? n : Math.min(n ?? s.max, s.max)),
      null,
    ),
  };
}

/** Pure, exact assignment used both by dispatch and at the last synchronous launch boundary. */
export function resolveUnitEscalation(
  run: Run,
  candidateIndex: number,
  live = run.config,
  selection: EscalationSelection = {},
): Resolution {
  const policy = run.unitEscalation;
  const candidate = policy?.candidates[candidateIndex];
  if (!policy || !candidate) return { reason: 'Unit escalation has no authorized candidate' };
  if (!policy.availability)
    return { reason: 'Unit escalation snapshot has no route authorization' };
  const chain = policy.chains.find((c) => c.slug === candidate.runtimeChain);
  const limits = [policy.ceiling];
  const configs = [...new Set<ResolvedConfig>([run.config, live])];
  for (const config of configs) {
    const current = findSpecialist(config, candidate.slug);
    const base = findSpecialist(config, policy.ceiling.slug);
    if (
      !current ||
      !base ||
      (current.runtimeChain ?? null) !== (candidate.runtimeChain ?? null) ||
      (!candidate.runtimeChain &&
        (current.runtime !== candidate.runtime ||
          current.model !== candidate.model ||
          current.variant !== candidate.variant ||
          current.reasoningEffort !== candidate.reasoningEffort))
    )
      return { reason: 'Unit escalation candidate is unavailable in this project' };
    limits.push(current, base);
  }
  const route = escalationRoute(
    candidate,
    chain,
    policy.availability,
    configs,
    run.provider,
    selection,
  );
  if ('reason' in route) return route;
  return { choice: route.choice, specialist: bounded(candidate, limits) };
}
