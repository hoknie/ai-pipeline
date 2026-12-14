import { describe, expect, it } from 'vitest';

import { readFeatureFlags } from '../../src/app/feature-flags/read.ts';

describe('experimental feature flags', () => {
  it.each([
    ['1', true],
    ['true', true],
    [' True ', true],
    ['\tTRUE\n', true],
    [' 1 ', true],
    ['false', false],
    ['0', false],
    ['', false],
    ['   ', false],
    ['ture', false],
    ['yes', false],
    ['on', false],
    ['2', false],
    [undefined, false],
  ])('reads value %j as %s', (value, expected) => {
    expect(readFeatureFlags({ EXPERIMENTAL_PREVIEW: value }).isEnabled('PREVIEW')).toBe(expected);
  });

  it.each(['', 'bad', 'Preview', '1BAD', '_BAD', 'BAD-NAME', 'BAD NAME', 'BAD.NAME', 'ФЛАГ'])(
    'ignores noncanonical name %j',
    (name) => {
      expect(readFeatureFlags({ [`EXPERIMENTAL_${name}`]: '1' }).isEnabled(name)).toBe(false);
    },
  );

  it('keeps canonical experiments independent and requires the exact prefix and lookup name', () => {
    const flags = readFeatureFlags({
      EXPERIMENTAL_FAST_V2: '1',
      EXPERIMENTAL_PREVIEW: ' True ',
      EXPERIMENTAL_ALT: 'false',
      OTHER: '1',
      experimental_LOWER_PREFIX: '1',
    });
    expect(flags.isEnabled('FAST_V2')).toBe(true);
    expect(flags.isEnabled('PREVIEW')).toBe(true);
    for (const name of [
      'ALT',
      'OTHER',
      'LOWER_PREFIX',
      'MISSING',
      'preview',
      'EXPERIMENTAL_PREVIEW',
    ]) {
      expect(flags.isEnabled(name)).toBe(false);
    }
  });

  it('snapshots only own entries without retaining the environment', () => {
    const environment: Record<string, string | undefined> = Object.assign(
      Object.create({ EXPERIMENTAL_INHERITED: '1' }),
      { EXPERIMENTAL_PREVIEW: '1' },
    );
    const flags = readFeatureFlags(environment);
    delete environment.EXPERIMENTAL_PREVIEW;
    environment.EXPERIMENTAL_ADDED = '1';
    expect(flags.isEnabled('PREVIEW')).toBe(true);
    expect(flags.isEnabled('INHERITED')).toBe(false);
    expect(flags.isEnabled('ADDED')).toBe(false);
    expect(readFeatureFlags(environment).isEnabled('PREVIEW')).toBe(false);
  });
});
