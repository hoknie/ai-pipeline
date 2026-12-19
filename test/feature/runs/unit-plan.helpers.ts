import {
  createRun,
  singleUnitScope,
  type NewRun,
  type RunState,
} from '../../../src/feature/runs/types/index.ts';
import { dispatch, transition } from '../../../src/feature/runs/machine/index.ts';
import type { Ctx } from '../../../src/feature/runs/machine/events.ts';
import { advanceUnit } from '../../../src/feature/runs/machine/unit-plan/revision.ts';
import {
  planSourceRef,
  type PlanRevision,
} from '../../../src/feature/runs/types/unit-plan/model.ts';
import type { VerificationReportContext } from '../../../src/feature/runs/types/verification/reports.ts';
import type { VerificationReceiptV1 } from '../../../src/feature/runs/types/verification/receipt.ts';
import { config } from './helpers.ts';
import { CONFIG } from './review/helpers.ts';
import { fingerprint } from './verification/helpers.ts';

export const planConfig = CONFIG.replace(
  'plan: { name: Planner,',
  'plan: { permissions: read, name: Planner,',
).replace('    feature:\n', '    feature:\n      continuation_envelope: { version: 1 }\n');

export function input(patch: Partial<NewRun> = {}): NewRun {
  const resolved = config(planConfig);
  resolved.pipelines[0]!.steps.find((s) => s.id === 'review')!.onReject!.review!.verification = {
    v: 1,
    revision: 'catalog-1',
    checks: [
      {
        id: 'target',
        command: 'npm test',
        scope: 'target',
        source: 'approved',
        revision: 'c1',
        argv: ['npm', 'test'],
        cwd: '.',
      },
      {
        id: 'gate',
        command: 'npm run check',
        scope: 'final',
        source: 'approved',
        revision: 'c1',
        argv: ['npm', 'run', 'check'],
        cwd: '.',
      },
    ],
  };
  return {
    id: 'plan00000001',
    repository: '/repo',
    pipeline: 'feature',
    number: 1,
    config: resolved,
    baseCommit: 'abc',
    dirtyWarning: false,
    now: 1000,
    split: false,
    groups: [{ title: 'Group', task: 'Implement three independently verified units' }],
    unitPlan: { v: 1, stepId: 'code' },
    implementationContinuation: {
      v: 1,
      automatic: true,
      attemptTimeoutMs: 2000,
      maxContinuations: 3,
      minAttemptMs: 1000,
      unitWallMs: 20000,
      unitTokens: 10000,
      stepWallMs: 30000,
      stepAgentMs: 12000,
      stepTokens: 30000,
    },
    ...patch,
  };
}

export function revision(state: RunState): PlanRevision {
  const sourceRef = planSourceRef(state.run.id, state.groups[0]!.slug);
  return {
    v: 1,
    revision: 'p1',
    parentRevision: null,
    sourceRef,
    units: ['first', 'second', 'third'].map((id, index) => ({
      id,
      unitRevision: `${id}-1`,
      goal: `Implement ${id}`,
      scope: [`src/${id}.ts`],
      criteria: [`${id} passes`],
      requirementRefs: [sourceRef],
      findingRefs: [],
      dependsOn: index ? [['first', 'second'][index - 1]!] : [],
      checkIds: ['target'],
    })),
    finalCheckIds: ['gate'],
  };
}

export function context(state: RunState, verification?: VerificationReportContext): Ctx {
  return {
    state,
    now: 2500,
    effects: [],
    checksCancelled: false,
    pausedRepair: false,
    verification,
  };
}

export function planned(request = input()) {
  const state = createRun(request);
  dispatch([state], 1100);
  const group = state.groups[0]!;
  const attempt = group.attempts.at(-1)!;
  const plan = revision(state);
  transition(
    state,
    {
      kind: 'report',
      group: group.slug,
      seq: attempt.seq,
      report: { verdict: 'done', summary: 'Plan', feedback: null, plan },
    },
    1200,
  );
  return { state, group, attempt, plan };
}

export function started(request = input()) {
  const f = planned(request);
  transition(
    f.state,
    {
      kind: 'attempt_exited',
      group: f.group.slug,
      seq: f.attempt.seq,
      exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
    },
    1300,
  );
  dispatch([f.state], 1400);
  const attempt = f.group.attempts.at(-1)!;
  return {
    state: f.state,
    group: f.group,
    attempt,
    scope: singleUnitScope(f.state, f.group, attempt)!,
  };
}

/** Isolate plan advancement after the ordinary receipt/handoff layer has accepted a unit. */
export function acceptCurrent(state: RunState) {
  const group = state.groups[0]!;
  const attempt = group.attempts.at(-1)!;
  const current = group.unitPlan!.units[group.unitPlan!.cursor]!;
  if (
    attempt.status !== 'running' ||
    attempt.stepId !== 'code' ||
    group.singleUnit!.unitId !== current.unitId
  )
    throw new Error(
      `Expected an active writer for ${current.unitId}, got ${attempt.stepId}/${group.singleUnit!.unitId}`,
    );
  for (const admission of group.singleUnit!.admissions) {
    admission.exited = true;
    admission.runtimeExited = true;
    admission.revoked = true;
    admission.tokenUsageKnown = true;
    admission.finalTokens = 0;
  }
  delete attempt.awaitingExit;
  attempt.usage = { inputTokens: 0, outputTokens: 0 };
  attempt.status = 'finished';
  attempt.report = {
    verdict: 'done',
    summary: 'Accepted',
    feedback: null,
    handoff: 'accepted',
    implementation: {
      files: [`${group.singleUnit!.unitId}.ts`],
      resolutions: [],
      checks: [{ receiptId: `target-${attempt.seq}` }],
    },
  };
  group.unitPlan!.units[group.unitPlan!.cursor]!.status = 'checking';
  const m = context(state);
  advanceUnit(m, group, attempt);
  return m.effects;
}

export function atFinal(request = input()) {
  const f = started(request);
  for (let index = 0; index < 3; index += 1) {
    if (f.group.unitPlan!.cursor !== index)
      throw new Error(`Expected unit cursor ${index}, got ${f.group.unitPlan!.cursor}`);
    acceptCurrent(f.state);
    if (index < 2) dispatch([f.state], 2000 + index);
  }
  if (
    f.group.unitPlan!.cursor !== 3 ||
    !f.group.unitPlan!.units.every((unit) => unit.status === 'accepted') ||
    f.group.unitPlan!.final?.status !== 'running'
  )
    throw new Error(
      'Final fixture requires all three accepted unit handoffs and a running final gate',
    );
  return { state: f.state, group: f.group, attempt: f.group.attempts.at(-1)! };
}

/** Exercise the real report -> descendant exit -> commit acknowledgement protocol. */
export function completeCurrent(
  state: RunState,
  outsideChanges: string[] = [],
  acknowledge = true,
) {
  const group = state.groups[0]!;
  const attempt = group.attempts.at(-1)!;
  const scope = singleUnitScope(state, group, attempt)!;
  const facts = verification(state, 'target');
  transition(state, { kind: 'unit_spawn_claimed', scope }, 2200);
  transition(
    state,
    {
      kind: 'attempt_session',
      group: group.slug,
      seq: attempt.seq,
      sessionId: `session-${attempt.seq}`,
    },
    2201,
  );
  transition(
    state,
    {
      kind: 'report',
      group: group.slug,
      seq: attempt.seq,
      report: {
        verdict: 'done',
        summary: 'Target checks passed',
        feedback: null,
        implementation: {
          files: [`${scope.unitId}.ts`],
          resolutions: (attempt.input.review?.findings ?? []).map((f) => ({
            id: f.id,
            change: 'Address scoped finding',
            tests: 'Fresh target check',
          })),
          checks: [{ receiptId: 'fresh-receipt' }],
        },
      },
    },
    2300,
    facts,
  );
  const deferred = transition(
    state,
    {
      kind: 'attempt_exited',
      group: group.slug,
      seq: attempt.seq,
      exit: {
        sessionId: `session-${attempt.seq}`,
        usage: { inputTokens: 0, outputTokens: 0 },
        failure: null,
        outsideChanges,
        writerTreeExited: false,
        writerElapsedMs: 100,
      },
    },
    2400,
    facts,
  );
  const committed = transition(
    state,
    {
      kind: 'unit_writer_exited',
      scope,
      elapsedMs: 100,
      outside: { outsideChanges, outsideChangesUnknown: false },
    },
    2401,
    facts,
  );
  const advanced = acknowledge
    ? transition(
        state,
        { kind: 'commit_succeeded', group: group.slug, seq: attempt.seq },
        2402,
        facts,
      )
    : [];
  return { deferred, committed, advanced };
}

export function verification(
  state: RunState,
  scope: 'target' | 'final' = 'final',
): VerificationReportContext {
  const group = state.groups[0]!;
  const attempt = group.attempts.at(-1)!;
  const policy = state.run.config.pipelines[0]!.steps.find((s) => s.id === 'review')!.onReject!
    .review!.verification!;
  const definition = policy.checks.find((c) => c.scope === scope)!;
  const receipt: VerificationReceiptV1 = {
    v: 1,
    id: 'fresh-receipt',
    runId: state.run.id,
    groupId: group.slug,
    stepId: attempt.stepId,
    unitId: group.singleUnit!.unitId,
    attemptSeq: attempt.seq,
    generation: attempt.generation,
    revision: policy.revision,
    planRevision: group.singleUnit!.planRevision,
    unitRevision: group.singleUnit!.unitRevision,
    inputRev: group.singleUnit!.inputRev,
    scope,
    checkId: definition.id,
    definition: { source: definition.source, revision: definition.revision },
    argv: definition.argv,
    cwd: definition.cwd,
    resolvedCwd: '/worktree',
    before: fingerprint,
    logRef: 'sealed-log',
    startedAt: 2100,
    provenance: { channel: 'daemon', invocationId: 'invocation', eventId: 'start' },
    status: 'passed',
    completion: {
      eventId: 'exit',
      endedAt: 2200,
      exitCode: 0,
      signal: null,
      timedOut: false,
      cancelled: false,
      after: fingerprint,
      logRef: 'sealed-log',
      logDigest: 'digest',
      logComplete: true,
    },
    managed: { key: 'managed-key', ordinal: 1, deadline: 5000 },
  };
  return {
    policy,
    scope: receipt,
    receipts: [receipt],
    current: { [receipt.id]: fingerprint },
    intactLogRefs: ['sealed-log'],
  };
}
