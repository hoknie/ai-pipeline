import { describe, expect, it } from 'vitest';
import { configFromFiles } from '../../../src/feature/swarm-config/services/index.ts';
import { ConfigLoadError } from '../../../src/feature/swarm-config/types/index.ts';

function config(field = '') {
  return configFromFiles({
    specialists: { coder: 'name: Coder' },
    pipelines: {
      feature: `${field}\nsteps: [{ id: code, specialist: coder }]`,
    },
  });
}

describe('pipeline continuation envelope opt-in', () => {
  it('preserves explicit v1 and leaves the absent field absent', () => {
    expect(config('continuation_envelope: { version: 1 }').pipelines[0]).toMatchObject({
      continuationEnvelope: { version: 1 },
    });
    expect(config().pipelines[0]).not.toHaveProperty('continuationEnvelope');
  });

  it('does not infer the selection from review/verification or a different pipeline', () => {
    const resolved = configFromFiles({
      specialists: { coder: 'name: Coder', reviewer: 'name: Reviewer\npermissions: read' },
      pipelines: {
        enabled: 'continuation_envelope: { version: 1 }\nsteps: [{ id: code, specialist: coder }]',
        legacy: `steps:
  - { id: code, specialist: coder }
  - id: review
    specialist: reviewer
    on_reject:
      goto: code
      max_rounds: 2
      review:
        required_checks: [npm test]
        verification:
          v: 1
          revision: checks-v1
          checks:
            - { id: test, command: npm test, scope: final, source: approved, revision: v1, argv: [npm, test], cwd: . }
`,
      },
    });
    expect(resolved.pipelines.find((pipeline) => pipeline.id === 'legacy')).not.toHaveProperty(
      'continuationEnvelope',
    );
  });

  it.each([
    ['null', ''],
    ['true', ''],
    ['[]', ''],
    ['1', ''],
    ['{}', '.version'],
    ['{ version: 2 }', '.version'],
    ['{ version: "1" }', '.version'],
    ['{ version: 1, extra: true }', '.extra'],
  ])('rejects %s with the exact field path', (value, suffix) => {
    try {
      config(`continuation_envelope: ${value}`);
      expect.unreachable('expected invalid configuration');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigLoadError);
      const detail = (error as ConfigLoadError).detail;
      expect(detail.kind).toBe('invalid');
      if (detail.kind === 'invalid') {
        expect(detail.errors).toContainEqual({
          file: 'pipelines/feature.yaml',
          path: `swarm.pipelines.feature.continuation_envelope${suffix}`,
          message: expect.any(String),
        });
      }
    }
  });
});
