import { describe, expect, it } from 'vitest';
import {
  classifyVerification,
  type VerificationCompletion,
} from '../../../../src/feature/runs/types/verification/receipt.ts';

const base: VerificationCompletion = {
  eventId: 'exit-1',
  endedAt: 20,
  exitCode: 0,
  signal: null,
  timedOut: false,
  cancelled: false,
  after: null,
  logRef: 'sealed-log',
  logDigest: 'sealed-digest',
  logComplete: true,
};
const receipt = { startedAt: 10 };

describe('verification observation classification', () => {
  it('distinguishes all five statuses without interpreting output', () => {
    expect(classifyVerification(receipt, null, true)).toBe('running');
    expect(classifyVerification(receipt, base, true)).toBe('passed');
    expect(classifyVerification(receipt, { ...base, exitCode: 2 }, true)).toBe('failed');
    expect(classifyVerification(receipt, { ...base, cancelled: true }, true)).toBe('interrupted');
    expect(classifyVerification(receipt, { ...base, exitCode: null }, true)).toBe('unknown');
  });

  it.each([{ cancelled: true }, { timedOut: true }, { signal: 'SIGTERM' }])(
    'never lets exit zero override interruption %j',
    (facts) => {
      expect(classifyVerification(receipt, { ...base, ...facts }, true)).toBe('interrupted');
    },
  );

  it.each([
    { cancelled: null },
    { timedOut: null },
    { exitCode: null },
    { logRef: null },
    { logComplete: false },
    { endedAt: 9 },
    { endedAt: Number.NaN },
    { exitCode: -1 },
  ])('does not turn incomplete observations into passed %j', (facts) => {
    expect(classifyVerification(receipt, { ...base, ...facts }, true)).toBe('unknown');
  });

  it('does not validate changed or unproven inputs', () => {
    expect(classifyVerification(receipt, base, false)).toBe('unknown');
  });
});
