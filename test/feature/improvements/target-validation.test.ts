import { expect, it } from 'vitest';
import { responseValidation } from '../../../src/app/improvements/response-validation.ts';
import type { ConfigService } from '../../../src/feature/swarm-config/services/index.ts';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { createImprovementsServices } from '../../../src/feature/improvements/services/index.ts';
import { command, events, scope } from './fixtures.ts';

it('rechecks the actual target after analysis instead of trusting an old pipeline snapshot', () => {
  let steps = [{ id: 'review' }];
  const config = { load: () => ({ pipelines: [{ id: 'p', steps }] }) } as unknown as ConfigService;
  const validate = responseValidation(config);
  const context = {
    repository: '/repo',
    pipeline: 'p',
    patternId: 'pattern',
    sources: [
      { sourceId: 'a', rootId: 'one' },
      { sourceId: 'b', rootId: 'two' },
    ],
    minIndependentRoots: 2,
    changes: ['additional_prompt' as const],
    targets: [{ pipeline: 'p', step: 'review', changeKind: 'additional_prompt' as const }],
  };
  const output = {
    patternId: 'pattern',
    sourceIds: ['a', 'b'],
    hypothesis: 'Require review evidence before returning work',
    target: context.targets[0],
    predictedSignal: { code: 'review_return', direction: 'decrease' },
  };
  expect(validate(output, context)).toMatchObject({ target: context.targets[0] });
  steps = [];
  expect(() => validate(output, context)).toThrow('Unknown or disallowed analysis target');
});

it('does not hand off a formerly valid hypothesis whose target has disappeared', () => {
  const database = new Database(':memory:');
  let exists = false;
  try {
    const services = createImprovementsServices({
      database,
      now: () => 1000,
      policy: { resolve: () => ({ mode: 'automatic_probes', revision: 'policy' }) },
      targetAvailable: () => exists,
    });
    for (const [index, event] of events().slice(0, 3).entries()) {
      services.state.record({
        ...command(index + 1, event),
        ...(event.type === 'hypothesize'
          ? {
              intent: {
                id: 'handoff:hypothesis',
                kind: 'generation' as const,
                payload: { hypothesisId: 'hypothesis' },
              },
            }
          : {}),
      });
    }
    expect(services.handoff.dispatch()).toBe(0);
    expect(services.state.show({ ...scope, id: 'one' }).state.stage).toBe('hypothesis');
    exists = true;
    expect(services.handoff.dispatch()).toBe(1);
    expect(services.handoff.dispatch()).toBe(0);
  } finally {
    database.close();
  }
});
