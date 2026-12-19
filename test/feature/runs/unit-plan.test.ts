import { describe, expect, it } from 'vitest';
import {
  createRun,
  assertUnitScope,
  singleUnitScope,
} from '../../../src/feature/runs/types/index.ts';
import { dispatch, transition } from '../../../src/feature/runs/machine/index.ts';
import {
  acceptPlanReport,
  finishFinal,
  installPlan,
} from '../../../src/feature/runs/machine/unit-plan/revision.ts';
import { validatePlanRevision } from '../../../src/feature/runs/types/unit-plan/validate.ts';
import { unitDescriptor } from '../../../src/feature/runs/types/unit-plan/current.ts';
import { unitPlanInput } from '../../../src/feature/runs/types/unit-plan/input.ts';
import {
  captureManagedImplementation,
  restoreManagedImplementation,
} from '../../../src/feature/runs/types/unit-plan/template.ts';
import type { PlanRevision } from '../../../src/feature/runs/types/unit-plan/model.ts';
import { managedTemplate } from '../../fixtures/managed-template.ts';
import { temporaryStorage } from '../storage.ts';
import {
  acceptCurrent,
  completeCurrent,
  atFinal,
  context,
  input,
  planned,
  revision,
  started,
  verification,
} from './unit-plan.helpers.ts';

function validate(plan: PlanRevision, parent?: PlanRevision, findings: string[] = []) {
  const state = createRun(input());
  const frozen = state.run.verificationPolicy!.pipelines.feature!.review!;
  validatePlanRevision(
    plan,
    parent,
    revision(state).sourceRef,
    [revision(state).sourceRef],
    findings,
    frozen.policy,
    frozen.requiredChecks,
  );
}

describe('creation-only sequential unit plans', () => {
  it('P9-10: uses the managed reviewer catalog despite a preceding legacy goto', () => {
    const request = input();
    const { config, pipeline } = request;
    const steps = config.pipelines[0]!.steps;
    const writer = steps.find((step) => step.id === 'code')!;
    const reviewer = steps.find((step) => step.id === 'review')!;
    writer.managedImplementation = { ...managedTemplate, v: 1, mode: 'units' };
    steps.splice(steps.indexOf(reviewer), 0, {
      ...reviewer,
      id: 'decoy',
      onReject: { goto: writer.id, maxRounds: 1 },
    });
    const snapshot = captureManagedImplementation({ pipeline }, config, config, 'default')!;
    expect(snapshot.reviewer).toBe('review');
    const restored = restoreManagedImplementation({ pipeline }, config, snapshot, 'default');
    const { state, group, attempt, plan } = planned({
      ...request,
      ...restored.policy,
      config: restored.config,
    });
    const catalog = unitPlanInput(state.run, group).split('\n')[3];
    expect(JSON.parse(catalog!)).toMatchObject({
      targetCheckIds: ['target'],
      finalCheckIds: ['gate'],
    });
    expect(attempt.report?.plan).toEqual(plan);
  });

  it('requires explicit opt-in and preserves legacy and explicit single-unit assignments', () => {
    const legacy = createRun(input({ unitPlan: undefined, implementationContinuation: undefined }));
    expect(legacy.run.unitPlan).toBeNull();
    expect(unitDescriptor(legacy, legacy.groups[0]!)).toBeUndefined();
    const singleUnit = {
      v: 1 as const,
      stepId: 'code',
      unitId: 'single',
      planRevision: 'old-plan',
      unitRevision: 'u1',
      inputRev: 'i1',
      budgetMs: 5000,
    };
    const single = createRun(input({ unitPlan: undefined, singleUnit }));
    expect(single.run.unitPlan).toBeNull();
    expect(unitDescriptor(single, single.groups[0]!)).toEqual(singleUnit);
    expect(() => createRun(input({ singleUnit }))).toThrow(/mutually exclusive/);
  });

  it('requires a read-only planner, continuation policy, envelope and mandatory final gate', () => {
    const noPlanner = input();
    noPlanner.config.specialists.find((s) => s.slug === 'plan')!.permissions = 'edit';
    expect(() => createRun(noPlanner)).toThrow(/read-only planner/);
    expect(() => createRun(input({ implementationContinuation: undefined }))).toThrow(
      /implementationContinuation/,
    );
    const noEnvelope = input();
    noEnvelope.config.pipelines[0]!.continuationEnvelope = undefined;
    expect(() => createRun(noEnvelope)).toThrow(/continuationEnvelope/);
    const noGate = input();
    noGate.config.pipelines[0]!.steps.find(
      (s) => s.id === 'review',
    )!.onReject!.review!.verification!.checks.pop();
    expect(() => createRun(noGate)).toThrow(/final npm run check/);
  });

  it('does not install an uncommitted planner suggestion, and installs a detached snapshot on exit', () => {
    const f = planned();
    expect(f.group.unitPlan).toBeUndefined();
    expect(f.group.singleUnit).toBeUndefined();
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
    expect(f.group.unitPlan?.cursor).toBe(0);
    expect(f.group.unitPlan?.units.map((u) => u.status)).toEqual(['planned', 'planned', 'planned']);
    f.plan.units[0]!.criteria.push('caller mutation');
    expect(f.group.unitPlan!.revision.units[0]!.criteria).not.toContain('caller mutation');
  });

  it('refuses foreign groups and implementation authors proposing a plan', () => {
    const f = started();
    const report = {
      verdict: 'done' as const,
      summary: 'replacement',
      feedback: null,
      plan: revision(f.state),
    };
    expect(() => acceptPlanReport(context(f.state), f.group, f.attempt, report)).toThrow(/author/);
    expect(() =>
      acceptPlanReport(context(f.state), structuredClone(f.group), f.attempt, report),
    ).toThrow(/not enabled/);
  });
});

describe('plan revision structure and compare-and-swap', () => {
  it('rejects reuse of an immutable historical revision even with the current parent', () => {
    const f = planned();
    installPlan(f.group, f.plan);
    installPlan(f.group, { ...f.plan, revision: 'p2', parentRevision: 'p1' });
    f.attempt.input.review = {
      role: 'recovery',
      reviewerStep: 'review',
      findings: [],
      requiredChecks: [],
    };
    const before = structuredClone(f.group.unitPlan);
    expect(() =>
      acceptPlanReport(context(f.state), f.group, f.attempt, {
        verdict: 'done',
        summary: 'Reused historical revision',
        feedback: null,
        plan: { ...f.plan, parentRevision: 'p2' },
      }),
    ).toThrow(/revision.*already used/);
    expect(f.group.unitPlan).toEqual(before);
  });
  it('accepts an ordered three-unit DAG', () => {
    expect(() => validate(revision(createRun(input())))).not.toThrow();
  });

  it.each<[string, (plan: PlanRevision) => void]>([
    [
      'duplicate IDs',
      (p) => {
        p.units[1]!.id = p.units[0]!.id;
      },
    ],
    [
      'empty ID',
      (p) => {
        p.units[0]!.id = ' ';
      },
    ],
    [
      'empty units',
      (p) => {
        p.units = [];
      },
    ],
    [
      'empty scope',
      (p) => {
        p.units[0]!.scope = [];
      },
    ],
    [
      'empty criteria',
      (p) => {
        p.units[0]!.criteria = [];
      },
    ],
    [
      'duplicate scope',
      (p) => {
        p.units[0]!.scope = ['same', 'same'];
      },
    ],
    [
      'unknown requirement',
      (p) => {
        p.units[0]!.requirementRefs = ['foreign'];
      },
    ],
    [
      'unknown finding',
      (p) => {
        p.units[0]!.findingRefs = ['R-foreign'];
      },
    ],
    [
      'empty coverage',
      (p) => {
        p.units[0]!.requirementRefs = [];
      },
    ],
    [
      'forward dependency',
      (p) => {
        p.units[0]!.dependsOn = ['second'];
      },
    ],
    [
      'self cycle',
      (p) => {
        p.units[0]!.dependsOn = ['first'];
      },
    ],
    [
      'unknown dependency',
      (p) => {
        p.units[1]!.dependsOn = ['missing'];
      },
    ],
    [
      'final check used as target',
      (p) => {
        p.units[0]!.checkIds = ['gate'];
      },
    ],
    [
      'target check used as final',
      (p) => {
        p.finalCheckIds = ['target'];
      },
    ],
    [
      'empty final checks',
      (p) => {
        p.finalCheckIds = [];
      },
    ],
    [
      'foreign source',
      (p) => {
        p.sourceRef = 'other-run';
      },
    ],
  ])('rejects %s', (_label, mutate) => {
    const plan = revision(createRun(input()));
    mutate(plan);
    expect(() => validate(plan)).toThrow(/unitPlan/);
  });

  it('rejects stale parents and semantic changes without a new unit revision', () => {
    const parent = revision(createRun(input()));
    const next = structuredClone(parent);
    next.revision = 'p2';
    expect(() => validate(next, parent)).toThrow(/stale parent/);
    next.parentRevision = 'p1';
    next.units[0]!.goal = 'Changed obligation';
    expect(() => validate(next, parent)).toThrow(/new revision/);
    next.units[0]!.unitRevision = 'first-2';
    expect(() => validate(next, parent)).not.toThrow();
    next.revision = 'p1';
    expect(() => validate(next, parent)).toThrow(/new and nonempty/);
  });

  it('does not let an unresolved finding disappear from replacement coverage', () => {
    const parent = revision(createRun(input()));
    parent.units[2]!.findingRefs = ['R1'];
    validate(parent, undefined, ['R1']);
    const next = structuredClone(parent);
    next.revision = 'p2';
    next.parentRevision = 'p1';
    next.units.pop();
    expect(() => validate(next, parent, ['R1'])).toThrow(/uncovered obligation R1/);
  });

  it('retains accepted evidence as history without renaming it into a new revision', () => {
    const f = started();
    acceptCurrent(f.state);
    const next = revision(f.state);
    next.revision = 'p2';
    next.parentRevision = 'p1';
    installPlan(f.group, next);
    expect(f.group.unitPlan!.history[0]!.units[0]).toMatchObject({
      status: 'accepted',
      handoff: { revision: 'p1' },
    });
    expect(f.group.unitPlan!.units.every((u) => u.status === 'planned' && !u.handoff)).toBe(true);
    expect(f.group.unitPlan!.assignments).toHaveLength(1);
  });
});

describe('sequential assignments and final barrier', () => {
  it('rejects delivery and worker done while the independent final gate is still running', () => {
    const f = atFinal();
    expect(() =>
      transition(
        f.state,
        { kind: 'deliver_requested', groups: [f.group.slug], force: false, files: [] },
        2600,
      ),
    ).toThrow(/only merged/);
    expect(() =>
      transition(
        f.state,
        {
          kind: 'report',
          group: f.group.slug,
          seq: f.attempt.seq,
          report: { verdict: 'done', summary: 'Claimed final success', feedback: null },
        },
        2600,
      ),
    ).toThrow(/not running/);
    expect(f.group.unitPlan!.final!.status).toBe('running');
    expect(f.state.run.finishedAt).toBeNull();
  });

  it('accepts a unit only after exact session, target receipt, physical exit and commit acknowledgement', () => {
    const f = started();
    const effects = completeCurrent(f.state);
    expect(effects.deferred).toEqual([]);
    expect(effects.committed.filter((e) => e.kind === 'commit')).toHaveLength(1);
    expect(f.attempt.report?.handoff).toBe('accepted');
    expect(f.group.unitPlan!.cursor).toBe(1);
    expect(f.group.unitPlan!.units[0]).toMatchObject({
      status: 'accepted',
      handoff: { seq: f.attempt.seq, receiptIds: ['fresh-receipt'] },
    });
    expect(
      [...effects.committed, ...effects.advanced].some(
        (e) => e.kind === 'merge' || e.kind === 'deliver',
      ),
    ).toBe(false);
  });

  it('advances three units, persists each handoff, and runs final checks instead of delivering', () => {
    let { state } = started();
    const store = temporaryStorage();
    try {
      for (const [index, id] of ['first', 'second', 'third'].entries()) {
        const group = state.groups[0]!;
        expect(group.singleUnit!.unitId).toBe(id);
        expect(group.unitPlan!.cursor).toBe(index);
        const effects = completeCurrent(state).advanced;
        expect(group.unitPlan!.cursor).toBe(index + 1);
        expect(group.unitPlan!.assignments[index]!.admissions.at(-1)).toMatchObject({
          exited: true,
          runtimeExited: true,
          tokenUsageKnown: true,
          finalTokens: 0,
        });
        expect(effects.some((e) => e.kind === 'merge' || e.kind === 'deliver')).toBe(false);
        expect(effects.some((e) => e.kind === 'run_unit_final')).toBe(index === 2);
        store.runs.saveRun(state);
        state = store.runs.loadRun(state.run.id)!;
        expect(state.groups[0]!.unitPlan!.units[index]).toMatchObject({
          status: 'accepted',
          handoff: { revision: 'p1' },
        });
        if (index < 2) dispatch([state], 2000 + index);
      }
      const group = state.groups[0]!;
      expect(group.unitPlan!.assignments.map((a) => a.unitId)).toEqual([
        'first',
        'second',
        'third',
      ]);
      expect(group.unitPlan!.final?.status).toBe('running');
      expect(group.status).toBe('running');
      expect(state.run.finishedAt).toBeNull();
      expect(dispatch([state], 2600)).toEqual([]);
    } finally {
      store.database.close();
    }
  });

  it('binds exact assignment scope and preserves old attempt identity after advancing', () => {
    const f = started();
    const original = structuredClone(f.scope);
    for (const field of [
      'runId',
      'groupId',
      'unitId',
      'planRevision',
      'unitRevision',
      'inputRev',
      'admissionId',
    ] as const) {
      expect(() =>
        assertUnitScope(f.state, f.group, f.attempt, { ...f.scope, [field]: 'foreign' }),
      ).toThrow();
    }
    transition(f.state, { kind: 'unit_elapsed', scope: f.scope, elapsedMs: 500 }, 1500);
    transition(f.state, { kind: 'unit_elapsed', scope: f.scope, elapsedMs: 500 }, 1500);
    expect(f.group.singleUnit!.spentMs).toBe(500);
    acceptCurrent(f.state);
    dispatch([f.state], 2000);
    const next = f.group.attempts.at(-1)!;
    expect(singleUnitScope(f.state, f.group, f.attempt)).toEqual(original);
    expect(singleUnitScope(f.state, f.group, next)!.unitId).toBe('second');
    expect(() => assertUnitScope(f.state, f.group, next, original)).toThrow();
  });

  it('holds scheduling while paused and keeps a cancelled writer fenced through retry', () => {
    const f = started();
    transition(f.state, { kind: 'hold', hold: 'frozen' }, 1500);
    expect(dispatch([f.state], 1600)).toEqual([]);
    expect(f.group.unitPlan!.cursor).toBe(0);
    transition(f.state, { kind: 'hold', hold: null }, 1700);
    transition(f.state, { kind: 'unit_spawn_claimed', scope: f.scope }, 1800);
    transition(f.state, { kind: 'cancel', group: f.group.slug, reason: 'stop' }, 1900);
    expect(() => assertUnitScope(f.state, f.group, f.attempt, f.scope)).toThrow(/revoked/);
    expect(() => transition(f.state, { kind: 'retry', group: f.group.slug }, 2000)).toThrow(
      /exit is unknown/,
    );
    expect(dispatch([f.state], 2100)).toEqual([]);
    expect(f.group.unitPlan!.cursor).toBe(0);
  });

  it('revokes a paused writer without accepting or advancing its unit', () => {
    const f = started();
    transition(f.state, { kind: 'unit_spawn_claimed', scope: f.scope }, 1500);
    const effects = transition(f.state, { kind: 'hold', hold: 'paused' }, 1600);
    expect(effects.some((e) => e.kind === 'stop_attempt' && e.seq === f.attempt.seq)).toBe(true);
    expect(f.attempt.reason?.kind).toBe('paused');
    expect(() => assertUnitScope(f.state, f.group, f.attempt, f.scope)).toThrow(/revoked/);
    expect(f.group.unitPlan!.cursor).toBe(0);
    expect(f.group.unitPlan!.final).toBeUndefined();
    expect(dispatch([f.state], 1700)).toEqual([]);
  });

  it.each(['missing', 'target', 'foreign', 'stale', 'unsealed'] as const)(
    'does not pass final with %s evidence',
    (kind) => {
      const f = atFinal();
      const facts = verification(f.state, kind === 'target' ? 'target' : 'final');
      if (kind === 'foreign') facts.receipts[0]!.groupId = 'foreign';
      if (kind === 'stale') facts.receipts[0]!.planRevision = 'p0';
      if (kind === 'unsealed') facts.intactLogRefs = [];
      const m = context(f.state, kind === 'missing' ? undefined : facts);
      // Keep the expected current identity distinct from the deliberately altered receipt.
      if (kind === 'foreign' || kind === 'stale')
        facts.scope = { ...facts.scope, groupId: f.group.slug, planRevision: 'p1' };
      finishFinal(m, f.group.slug, f.attempt.seq, ['fresh-receipt'], 100);
      expect(f.group.unitPlan!.final!.status).toBe('failed');
      expect(f.group.status).toBe('failed');
      expect(m.effects).toEqual([]);
      expect(f.attempt.report!.finalImplementation).toBeUndefined();
    },
  );

  it('requires the matching final event and advances only once after a fresh final receipt', () => {
    const f = atFinal();
    const facts = verification(f.state);
    const event = {
      kind: 'unit_final_finished' as const,
      group: f.group.slug,
      seq: f.attempt.seq,
      receiptIds: ['fresh-receipt'],
      elapsedMs: 100,
    };
    transition(f.state, { ...event, seq: event.seq - 1 }, 2600, facts);
    expect(f.group.unitPlan!.final!.status).toBe('running');
    transition(f.state, event, 2700, facts);
    expect(f.group.unitPlan!.final!.status).toBe('passed');
    expect(f.group.pending?.stepIndex).toBe(2);
    expect(f.attempt.report!.finalImplementation!.checks).toEqual([{ receiptId: 'fresh-receipt' }]);
    const snapshot = structuredClone(f.group.unitPlan);
    transition(f.state, event, 2800, facts);
    expect(f.group.unitPlan).toEqual(snapshot);
    expect(f.state.run.finishedAt).toBeNull();
  });
});
