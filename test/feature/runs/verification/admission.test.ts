import { describe, expect, it } from 'vitest';
import { transition } from '../../../../src/feature/runs/machine/index.ts';
import {
  CHECK_ADMISSION_LIMIT,
  CHECK_TIMEOUT_MS,
  CHECK_RERUN_REASON_LIMIT,
  checkAdmissionKey,
  selectCheckAdmission,
} from '../../../../src/feature/runs/types/verification/admission.ts';
import { temporaryStorage } from '../../storage.ts';
import { observation } from './helpers.ts';

function managed() {
  const fixture = observation();
  const { start } = fixture;
  start.managed = {
    key: checkAdmissionKey(start, start.checkId, start.definition.revision, start.before),
    deadline: start.startedAt + CHECK_TIMEOUT_MS,
    ordinal: 1,
  };
  return fixture;
}

describe('durable managed admission', () => {
  it('uses the same exact rerun reason boundary as the worker schema', () => {
    const { state, start, completion } = managed();
    transition(state, { kind: 'verification_started', start }, 1600);
    transition(
      state,
      { kind: 'verification_finished', id: start.id, scope: start, completion },
      1700,
    );
    expect(
      selectCheckAdmission(state.verificationReceipts!, start, start.managed!.key, {
        previousId: start.id,
        reason: 'x'.repeat(CHECK_RERUN_REASON_LIMIT),
      }),
    ).toBeUndefined();
    expect(() =>
      selectCheckAdmission(state.verificationReceipts!, start, start.managed!.key, {
        previousId: start.id,
        reason: 'x'.repeat(CHECK_RERUN_REASON_LIMIT + 1),
      }),
    ).toThrow(/bounded diagnostic reason/);
  });
  it('admits the first pass of all 50 distinct required final catalog checks', () => {
    const { state, attempt, start, completion } = managed();
    const template = attempt.input.review!.verification!.checks[0]!;
    const checks = Array.from({ length: 50 }, (_, i) => ({
      ...template,
      id: `check-${i}`,
      command: `npm run check-${i}`,
    }));
    attempt.input.review!.verification!.checks = checks;
    attempt.input.review!.requiredChecks = checks.map((check) => check.command);
    expect(CHECK_ADMISSION_LIMIT).toBeGreaterThanOrEqual(checks.length);
    for (const [index, check] of checks.entries()) {
      const item = {
        ...start,
        id: `receipt-${index}`,
        checkId: check.id,
        provenance: { ...start.provenance, invocationId: `invocation-${index}` },
        managed: {
          ...start.managed!,
          ordinal: index + 1,
          key: checkAdmissionKey(start, check.id, check.revision, start.before),
        },
      };
      transition(state, { kind: 'verification_started', start: item }, 1600);
      transition(
        state,
        {
          kind: 'verification_finished',
          id: item.id,
          scope: item,
          completion,
        },
        1700,
      );
    }
    expect(state.verificationReceipts).toHaveLength(50);
    expect(state.verificationReceipts!.every((receipt) => receipt.status === 'passed')).toBe(true);
  });
  it('closes a physically cleaned revoked admission without reviving its authorization', () => {
    const { state, attempt, start, completion } = managed();
    transition(state, { kind: 'verification_started', start }, 1600);
    attempt.status = 'cancelled';
    const interrupted = {
      ...completion,
      eventId: 'cleanup',
      after: null,
      exitCode: null,
      cancelled: true,
      logComplete: false,
    };
    transition(
      state,
      { kind: 'verification_interrupted', id: start.id, completion: interrupted },
      1700,
    );
    expect(state.verificationReceipts![0]!.status).toBe('interrupted');
    expect(state.verificationReceipts![0]!.managed!.ordinal).toBe(1);
    expect(attempt.status).toBe('cancelled');
  });
  it('selects the same running/terminal receipt without another admission', () => {
    const { state, start, completion } = managed();
    transition(state, { kind: 'verification_started', start }, 1600);
    expect(selectCheckAdmission(state.verificationReceipts!, start, start.managed!.key)?.id).toBe(
      start.id,
    );
    transition(
      state,
      { kind: 'verification_finished', id: start.id, scope: start, completion },
      1700,
    );
    expect(
      selectCheckAdmission(state.verificationReceipts!, start, start.managed!.key)?.status,
    ).toBe('passed');
    const other = {
      ...start,
      id: 'duplicate',
      provenance: { ...start.provenance, invocationId: 'other' },
    };
    expect(() => transition(state, { kind: 'verification_started', start: other }, 1700)).toThrow(
      /duplicate/,
    );
    expect(state.verificationReceipts).toHaveLength(1);
  });

  it('records a CAS successor, replays it and rejects conflicting or unreasoned reruns', () => {
    const { state, start, completion } = managed();
    transition(state, { kind: 'verification_started', start }, 1600);
    const rerun = { previousId: start.id, reason: 'flaky external service diagnostic' };
    expect(() =>
      selectCheckAdmission(state.verificationReceipts!, start, start.managed!.key, rerun),
    ).toThrow(/terminal/);
    transition(
      state,
      { kind: 'verification_finished', id: start.id, scope: start, completion },
      1700,
    );
    const next = {
      ...start,
      id: 'receipt-2',
      provenance: { ...start.provenance, invocationId: 'second' },
      managed: { ...start.managed!, ordinal: 2, rerun },
    };
    transition(state, { kind: 'verification_started', start: next }, 1800);
    transition(state, { kind: 'verification_started', start: structuredClone(next) }, 1801);
    expect(
      selectCheckAdmission(state.verificationReceipts!, start, start.managed!.key, rerun)?.id,
    ).toBe(next.id);
    expect(() =>
      selectCheckAdmission(state.verificationReceipts!, start, start.managed!.key, {
        ...rerun,
        reason: 'other',
      }),
    ).toThrow(/conflicting/);
    expect(() =>
      selectCheckAdmission(state.verificationReceipts!, start, start.managed!.key, {
        ...rerun,
        reason: ' ',
      }),
    ).toThrow(/reason/);
    expect(state.verificationReceipts).toHaveLength(2);
  });

  it('never replenishes a spent budget across persistence or changed inputs', () => {
    const { state, start } = managed();
    const store = temporaryStorage();
    try {
      for (let ordinal = 1; ordinal <= CHECK_ADMISSION_LIMIT; ordinal++) {
        const before = { ...start.before, digest: `input-${ordinal}` };
        const item = {
          ...start,
          before,
          id: `receipt-${ordinal}`,
          provenance: { ...start.provenance, invocationId: `invocation-${ordinal}` },
          managed: {
            ...start.managed!,
            ordinal,
            key: checkAdmissionKey(start, start.checkId, start.definition.revision, before),
          },
        };
        transition(state, { kind: 'verification_started', start: item }, 1600);
      }
      store.runs.saveRun(state);
      const reopened = store.runs.loadRun(state.run.id)!;
      expect(reopened.verificationReceipts).toHaveLength(CHECK_ADMISSION_LIMIT);
      const next = {
        ...start,
        id: 'extra',
        provenance: { ...start.provenance, invocationId: 'extra' },
        managed: { ...start.managed!, ordinal: CHECK_ADMISSION_LIMIT + 1 },
      };
      expect(() =>
        transition(reopened, { kind: 'verification_started', start: next }, 1700),
      ).toThrow(/admission/);
      expect(reopened.verificationReceipts).toHaveLength(CHECK_ADMISSION_LIMIT);
    } finally {
      store.database.close();
    }
  });
});
