import { describe, expect, it } from 'vitest';
import { observationsView } from '../../src/presentation/ipc/views/observations/attempt.ts';
import { formatObservations } from '../../src/presentation/format/observations/attempt.ts';
import { transition } from '../../src/feature/runs/machine/index.ts';
import { observation } from '../feature/runs/verification/helpers.ts';

describe('bounded repair observation scope', () => {
  it('distinguishes selection, claim, physical launch and terminal accounting on the same decision', () => {
    const { state, attempt: source } = observation();
    const group = state.groups[0]!;
    const base = state.run.config.specialists[0]!;
    state.run.unitEscalation = {
      v: 1,
      maxPerStep: 1,
      maxPerUnit: 1,
      candidates: [base],
      ceiling: base,
      stepId: source.stepId,
      chains: [],
      returnPolicy: 'after_repair',
    };
    state.run.progressObservations = { v: 1 };
    state.run.implementationProgress = { v: 1, mode: 'enforce' };
    const descriptor = {
      v: 1 as const,
      stepId: source.stepId,
      unitId: 'A',
      planRevision: 'plan',
      unitRevision: 'a1',
      inputRev: 'i1',
      budgetMs: 5000,
    };
    group.singleUnit = { ...descriptor, spentMs: 710, admissions: [] };
    const scope = {
      ...descriptor,
      groupId: group.slug,
      runId: state.run.id,
      attemptSeq: source.seq,
      generation: source.generation,
      admissionId: 'source',
    };
    source.progressDecision = {
      id: 'decision',
      class: 'repeated-error',
      mode: 'enforce',
      reason: 'Repeated check failure',
      refs: [],
      action: 'recovery',
      disposition: 'awaiting_exit',
      escalation: {
        scope,
        baseSpecialist: base.slug,
        requestedProvider: 'pin',
        requestedModel: 'requested',
      },
    };
    const read = (seq = source.seq) => observationsView(state, group.slug, seq);
    source.progressDecision.escalation!.authority = {
      permissions: 'edit',
      allowCommands: ['private-script --credential=private-value'],
    };
    expect(JSON.stringify(read())).not.toContain('private-value');
    expect(read().escalation).toMatchObject({
      actualModel: null,
      budgetDelta: { attempts: 0, timeMs: 0, tokens: 0 },
    });
    const target = structuredClone(source);
    delete target.progressDecision;
    target.seq++;
    target.model = 'effective';
    target.provider = 'pin';
    target.input.review!.progressRecovery = { sourceSeq: source.seq, decisionId: 'decision' };
    group.attempts.push(target);
    const charge = {
      attemptSeq: target.seq,
      admissionId: 'repair',
      generation: target.generation,
      assignment: descriptor,
      revoked: false,
      exited: false,
      spawned: true,
      elapsedMs: 0,
      runtimeExited: false,
      tokenUsageKnown: false,
      finalTokens: 0,
    };
    group.singleUnit.admissions.push(charge);
    source.progressDecision.escalation!.admissionId = charge.admissionId;
    expect(read().escalation).toMatchObject({
      actualProvider: null,
      actualModel: null,
      budgetDelta: { attempts: 1, timeMs: null, tokens: null },
    });
    transition(
      state,
      {
        kind: 'attempt_observation',
        group: group.slug,
        seq: target.seq,
        stamp: {
          epoch: 'e',
          at: 1,
          fact: {
            v: 1,
            parser: 1,
            ordinal: 1,
            source: 'daemon',
            kind: 'process',
            boundary: 'begin',
          },
        },
      },
      1000,
    );
    Object.assign(charge, {
      runtimeExited: true,
      elapsedMs: 13,
      tokenUsageKnown: true,
      finalTokens: 0,
    });
    const expected = {
      requestedProvider: 'pin',
      requestedModel: 'requested',
      actualProvider: 'pin',
      actualModel: 'effective',
      reason: 'Repeated check failure',
      budgetDelta: { attempts: 1, timeMs: 13, tokens: 0 },
    };
    expect(read().escalation).toEqual(expected);
    expect(read(target.seq).escalation).toEqual(expected);
    expect(formatObservations(read())).toContain('tokens=0, timeMs=13');
    charge.tokenUsageKnown = false;
    expect(formatObservations(read())).toContain('tokens=unknown');
    const next = structuredClone(target);
    next.seq++;
    delete next.input.review!.progressRecovery;
    group.attempts.push(next);
    expect(read(next.seq).escalation).toBeUndefined();
    expect(read().escalation?.actualModel).toBe('effective');
    // Missing accounting is different from a refusal before reservation.
    group.singleUnit.admissions = [];
    expect(read().escalation?.budgetDelta).toEqual({ attempts: 1, tokens: null, timeMs: null });
    expect(() => observationsView(state, 'unrelated-group', target.seq)).toThrow('scope not found');
    delete state.run.unitEscalation;
    expect(read(target.seq).escalation).toBeUndefined();
  });
});
