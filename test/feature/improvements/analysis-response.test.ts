import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  analysisResponseSchema,
  parseAnalysisResponse,
  type AnalysisResponseContext,
} from '../../../src/feature/improvements/clients/analysis/response.ts';
import type {
  AnalysisResponse,
  Hypothesis,
} from '../../../src/feature/improvements/types/entities.ts';
import { validateEntity } from '../../../src/feature/improvements/services/validate.ts';
import { improvementEntitySchema } from '../../../src/presentation/ipc/contract/improvements/state.ts';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { ImprovementStateRepository } from '../../../src/feature/improvements/repositories/state.ts';
import { entity, state } from './fixtures.ts';

const context: AnalysisResponseContext = {
  patternId: 'pattern',
  sources: [
    { sourceId: 'fact', rootId: 'root-a' },
    { sourceId: 'fact-a-again', rootId: 'root-a' },
    { sourceId: 'fact-b', rootId: 'root-b' },
  ],
  minIndependentRoots: 2,
  targets: [{ pipeline: 'build', step: 'review', changeKind: 'additional_prompt' }],
  changes: ['additional_prompt'],
};
function response(): AnalysisResponse {
  return {
    patternId: 'pattern',
    sourceIds: ['fact', 'fact-b'],
    hypothesis: 'Require review to verify the check output before approving changes',
    target: { pipeline: 'build', step: 'review', changeKind: 'additional_prompt' },
    predictedSignal: { code: 'review_return', direction: 'decrease' },
  };
}

describe('structured analysis response', () => {
  it('accepts a bounded concrete hypothesis backed by independent snapshot roots', () => {
    expectTypeOf<z.infer<typeof analysisResponseSchema>>().toEqualTypeOf<AnalysisResponse>();
    expect(parseAnalysisResponse(response(), context)).toEqual(response());
  });

  it.each([
    { hypothesis: '' },
    { hypothesis: '   ' },
    { hypothesis: 'a'.repeat(4001) },
    { patternId: 'another-pattern' },
    { sourceIds: ['fact', 'fact'] },
    { sourceIds: ['fact', 'foreign-fact'] },
    { sourceIds: ['fact', 'fact-a-again'] },
    { sourceIds: ['fact'] },
    { sourceIds: ['fact', 'fact-b', 'foreign-fact'] },
    { sourceIds: Array.from({ length: 101 }, (_, n) => `fact-${n}`) },
    { target: { pipeline: 'other', step: 'review', changeKind: 'additional_prompt' } },
    { target: { pipeline: 'build', step: 'missing', changeKind: 'additional_prompt' } },
    { target: { pipeline: 'build', step: 'review', changeKind: 'instruction' } },
    { target: { pipeline: 'build', step: 'review', changeKind: 'arbitrary_code' } },
    { predictedSignal: { code: '', direction: 'decrease' } },
    { predictedSignal: { code: '   ', direction: 'decrease' } },
    { predictedSignal: { code: 'unknown', direction: 'decrease' } },
    { predictedSignal: { code: 'infrastructure', direction: 'decrease' } },
    { predictedSignal: { code: 'review_return', direction: '' } },
    { predictedSignal: { code: 'review_return', direction: 'unchanged' } },
    { predictedSignal: null },
    { id: 'model-owned-id' },
    { rev: 42 },
    { target: { ...response().target, extra: true } },
    { predictedSignal: { ...response().predictedSignal, extra: true } },
  ])('rejects unverifiable or out-of-contract fields: %j', (patch) => {
    expect(() => parseAnalysisResponse({ ...response(), ...patch }, context)).toThrow();
  });

  it('uses the configured independent threshold rather than the source count', () => {
    expect(() => parseAnalysisResponse(response(), { ...context, minIndependentRoots: 3 })).toThrow(
      'Independent snapshot',
    );
    for (const minIndependentRoots of [0, 1, 2.5, Infinity])
      expect(() => parseAnalysisResponse(response(), { ...context, minIndependentRoots })).toThrow(
        'Independent snapshot',
      );
  });

  it('does not infer target existence from a permitted change kind', () => {
    expect(() =>
      parseAnalysisResponse(response(), {
        ...context,
        targets: [{ pipeline: 'build', step: 'implement', changeKind: 'additional_prompt' }],
      }),
    ).toThrow('disallowed analysis target');
  });

  it('honors an empty effective policy change allowlist', () => {
    expect(() => parseAnalysisResponse(response(), { ...context, changes: [] })).toThrow(
      'disallowed analysis target',
    );
  });
});

describe('new and historical hypotheses', () => {
  function hypothesis(): Hypothesis {
    return entity('hypothesis', 3) as Hypothesis;
  }

  it('records the structured form with matching problem evidence', () => {
    const value = hypothesis();
    expect(() => validateEntity(value, { ...state(), rev: 3 })).not.toThrow();
    expect(improvementEntitySchema.parse(value)).toEqual(value);
  });

  it.each(['target', 'hypothesis', 'predictedSignal', 'sourceIds', 'patternId'] as const)(
    'rejects new hypotheses missing %s',
    (field) => {
      const value = hypothesis();
      delete value[field];
      expect(() => validateEntity(value, { ...state(), rev: 3 })).toThrow();
    },
  );

  it('rejects foreign evidence, duplicate references and a mismatching pattern in state writes', () => {
    for (const patch of [
      { sourceIds: ['fact', 'foreign-fact'] },
      { sourceIds: ['fact', 'fact'] },
      { patternId: 'other' },
      { target: { pipeline: 'other', step: 'review', changeKind: 'additional_prompt' } },
      { predictedSignal: { code: '  ', direction: 'decrease' as const } },
    ])
      expect(() =>
        validateEntity({ ...hypothesis(), ...patch } as Hypothesis, { ...state(), rev: 3 }),
      ).toThrow();
  });

  it('reads persisted legacy hypotheses through storage and IPC but rejects new recording', () => {
    const legacy: Hypothesis = {
      ...hypothesis(),
      patternId: undefined,
      sourceIds: undefined,
      hypothesis: undefined,
      target: undefined,
      predictedSignal: undefined,
    };
    const stored = JSON.parse(JSON.stringify(legacy)) as Hypothesis;
    const snapshot = {
      ...state(),
      rev: 3,
      stage: 'hypothesis',
      entities: [entity('problem', 1), stored],
    };
    const database = new Database(':memory:');
    try {
      database
        .prepare(
          'INSERT INTO improvements (id, repository, pipeline, rev, stage, state_json) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run('one', '/project', 'build', 3, 'hypothesis', JSON.stringify(snapshot));
      const read = new ImprovementStateRepository(database).find('one')!;
      expect(read.entities[1]).toEqual(stored);
      expect(improvementEntitySchema.parse(read.entities[1])).toEqual(stored);
      expect(() => validateEntity(stored, { ...state(), rev: 3 })).toThrow('Structured hypothesis');
    } finally {
      database.close();
    }
  });
});
