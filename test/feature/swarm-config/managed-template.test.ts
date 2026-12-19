import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';

import { parseConfig } from '../../../src/feature/swarm-config/services/index.ts';
import { applyVariant, ConfigLoadError } from '../../../src/feature/swarm-config/types/index.ts';
import { managedTemplate, withManagedTemplate } from '../../fixtures/managed-template.ts';
import { planConfig } from '../runs/unit-plan.helpers.ts';

const config = planConfig.replace(
  'required_checks: [npm run check]',
  'required_checks: [npm run check], verification: { v: 1, revision: catalog-1, checks: [{ id: target, command: npm test, scope: target, source: fixture, revision: c1, argv: [npm, test], cwd: . }, { id: gate, command: npm run check, scope: final, source: fixture, revision: c1, argv: [npm, run, check], cwd: . }] }',
);

describe('managed implementation config', () => {
  it('checks the reviewer after variant skips and respects explicit opt-out', () => {
    const doc = parse(withManagedTemplate(config));
    const variants = doc.swarm.pipelines.feature.variants;
    variants.legacy.skip = ['review'];
    expect(() => parseConfig(stringify(doc))).not.toThrow();
    variants.inherit.skip = ['review'];
    expect(() => parseConfig(stringify(doc))).toThrow(/managed reviewer/);
  });
  it('survives YAML serialization, preserves ordered escalation and distinguishes inherit from off', () => {
    const template = {
      ...managedTemplate,
      escalation: { candidates: ['strong', 'coder'], maxPerUnit: 1, maxPerStep: 2 },
    };
    const resolved = parseConfig(stringify(parse(withManagedTemplate(config, template))));
    const effective = (variant: string) =>
      applyVariant(resolved, 'feature', variant).pipelines[0]!.steps[1]!.managedImplementation;
    expect(effective('default')).toEqual(template);
    expect(effective('inherit')).toEqual(template);
    expect(effective('legacy')).toBe(false);
    expect(parseConfig(config).pipelines[0]!.steps[1]).not.toHaveProperty('managedImplementation');
  });

  it.each([
    [{ targetChecks: ['gate'] }, 'targetChecks'],
    [{ limits: { ...managedTemplate.limits, minAttemptMs: 4000 } }, 'limits.minAttemptMs'],
    [{ criteria: [] }, 'criteria'],
  ])('reports the precise invalid field for %j', (patch, field) => {
    try {
      parseConfig(withManagedTemplate(config, { ...managedTemplate, ...patch }));
      expect.unreachable('expected invalid configuration');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigLoadError);
      expect((error as ConfigLoadError).detail).toMatchObject({
        kind: 'invalid',
        errors: expect.arrayContaining([
          expect.objectContaining({
            path: `swarm.pipelines.feature.steps[1].managed_implementation.${field}`,
          }),
        ]),
      });
    }
  });
});
