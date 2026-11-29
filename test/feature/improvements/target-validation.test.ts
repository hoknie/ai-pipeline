import { expect, it } from 'vitest';
import { responseValidation } from '../../../src/app/improvements/response-validation.ts';
import type { ConfigService } from '../../../src/feature/swarm-config/services/index.ts';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { createImprovementsServices } from '../../../src/feature/improvements/services/index.ts';
import { command, events, scope } from './fixtures.ts';
import { resolveImprovementPolicy } from '../../../src/feature/swarm-config/services/improvements/resolve.ts';
import { improvementSettingsSchema } from '../../../src/feature/swarm-config/services/improvements/schema.ts';
import type { HypothesisTarget } from '../../../src/feature/improvements/types/entities.ts';
import { improvementEntitySchema } from '../../../src/presentation/ipc/contract/improvements/state.ts';
import { entity, state } from './fixtures.ts';
import { validateEntity } from '../../../src/feature/improvements/services/validate.ts';
import { improvementAnalyzer } from '../../../src/app/improvements/analyzer.ts';
import type { AgentsService } from '../../../src/feature/agents/services/index.ts';
import type { AnalysisInput } from '../../../src/feature/improvements/types/analysis.ts';
import type { BoundedClaudeTransport } from '../../../src/feature/improvements/clients/bounded/claude.ts';

it.each([['additional_prompt'], ['additional_prompt', 'skill_reference']] as const)(
  'offers only effective allowed analyzer targets: %j',
  (...changes) => {
    const config = {
      load: () => ({
        runtimes: { claude: { env: {}, args: [] } },
        pipelines: [{ id: 'p', steps: [{ id: 'review' }] }],
      }),
      resolveImprovementPolicy: () => ({ changes }),
    } as unknown as ConfigService;
    const agents = {
      isEnabled: () => true,
      environment: {},
      commandFor: () => 'unused',
    } as unknown as AgentsService;
    const analyzer = improvementAnalyzer(config, agents);
    // Inspect the actual bounded transport catalog without invoking a real agent.
    const transport = (
      analyzer as unknown as { transport: (input: AnalysisInput) => BoundedClaudeTransport }
    ).transport;
    expect(transport({ repository: '/repo', pipeline: 'p' } as AnalysisInput).targets).toEqual(
      changes.map((changeKind) => ({ pipeline: 'p', step: 'review', changeKind })),
    );
  },
);

it.each(['additional_prompt', 'skill_reference'] as const)(
  'validates %s against current steps and the effective allowlist',
  (changeKind) => {
    const config = {
      load: () => ({ pipelines: [{ id: 'p', steps: [{ id: 'review' }] }] }),
    } as unknown as ConfigService;
    const validate = responseValidation(config);
    const target: HypothesisTarget = { pipeline: 'p', step: 'review', changeKind };
    const context = {
      repository: '/repo',
      pipeline: 'p',
      patternId: 'pattern',
      sources: [
        { sourceId: 'a', rootId: 'one' },
        { sourceId: 'b', rootId: 'two' },
      ],
      minIndependentRoots: 2,
      changes: [changeKind],
      targets: [target],
    };
    const response = {
      patternId: 'pattern',
      sourceIds: ['a', 'b'],
      hypothesis: 'Verify evidence',
      target,
      predictedSignal: { code: 'review_return', direction: 'decrease' },
    };
    expect(validate(response, context).target).toEqual(target);
    expect(() => validate(response, { ...context, changes: [] })).toThrow(
      'disallowed analysis target',
    );
    expect(() =>
      validate({ ...response, target: { ...target, step: 'missing' } }, context),
    ).toThrow('disallowed analysis target');
    expect(() =>
      validate({ ...response, target: { ...target, changeKind: 'model' } }, context),
    ).toThrow('Invalid analysis response');
  },
);

it('preserves old opt-in and intersects explicitly enabled skill-reference permission', () => {
  const global = { changes: ['additional_prompt'] as HypothesisTarget['changeKind'][] };
  const project = {
    changes: ['additional_prompt', 'skill_reference'] as HypothesisTarget['changeKind'][],
  };
  expect(resolveImprovementPolicy(global, project).changes).toEqual(['additional_prompt']);
  expect(resolveImprovementPolicy(project, global).changes).toEqual(['additional_prompt']);
  expect(resolveImprovementPolicy(project, project).changes).toEqual(project.changes);
  expect(resolveImprovementPolicy({}, project).changes).toEqual([]);
  expect(improvementSettingsSchema.safeParse({ changes: ['model'] }).success).toBe(false);
});

it('records and transports a skill-reference hypothesis without changing its evidence', () => {
  const value = entity('hypothesis', 3);
  if (value.kind !== 'hypothesis') throw new Error('Expected hypothesis fixture');
  value.target = { pipeline: value.pipeline, step: 'review', changeKind: 'skill_reference' };
  expect(() => validateEntity(value, { ...state(), rev: 3 })).not.toThrow();
  expect(improvementEntitySchema.parse(value)).toEqual(value);
});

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
