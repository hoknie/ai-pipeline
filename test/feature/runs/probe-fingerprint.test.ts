import { expect, it } from 'vitest';
import { probeAdmissionFingerprint } from '../../../src/feature/runs/services/probes/fingerprint.ts';

it('canonicalizes nested config keys without losing variant order or config differences', () => {
  const first = {
    variants: ['baseline', 'candidate'],
    config: { model: 'a', nested: { b: 2, a: 1 } },
  };
  const reordered = {
    config: { nested: { a: 1, b: 2 }, model: 'a' },
    variants: ['baseline', 'candidate'],
  };
  expect(probeAdmissionFingerprint(first)).toBe(probeAdmissionFingerprint(reordered));
  expect(probeAdmissionFingerprint(first)).not.toBe(
    probeAdmissionFingerprint({ ...first, variants: ['candidate', 'baseline'] }),
  );
  expect(probeAdmissionFingerprint(first)).not.toBe(
    probeAdmissionFingerprint({ ...first, config: { ...first.config, model: 'b' } }),
  );
});
