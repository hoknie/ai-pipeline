import { expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  generationResponseSchema,
  parseGenerationResponse,
} from '../../../src/feature/improvements/clients/generation/response.ts';
import type { GenerationOutput } from '../../../src/feature/improvements/types/generation.ts';

const prompt = {
  schemaVersion: 1,
  operation: { kind: 'additional_prompt', text: 'Check review evidence.' },
};

it('has exactly the public output shape', () => {
  expectTypeOf<z.infer<typeof generationResponseSchema>>().toEqualTypeOf<GenerationOutput>();
});

it.each([
  prompt,
  { schemaVersion: 1, operation: { kind: 'skill_reference', skill: 'review-evidence' } },
  {
    schemaVersion: 1,
    operation: { kind: 'skill_reference', skill: 'opsx:propose', replaces: 'old-skill' },
  },
])('accepts exactly one supported operation: %j', (value) => {
  expect(parseGenerationResponse(value)).toEqual(value);
});

it.each([
  '{invalid json',
  JSON.stringify(prompt),
  null,
  [],
  { ...prompt, schemaVersion: 2 },
  { operation: prompt.operation },
  { ...prompt, extra: true },
  { ...prompt, scope: { repository: '/other', pipeline: 'other' } },
  { ...prompt, evidence: ['forged'] },
  { ...prompt, sourceIds: ['forged'] },
  { ...prompt, target: { pipeline: 'other', step: 'other' } },
  { ...prompt, operation: [prompt.operation, prompt.operation] },
  { ...prompt, operations: [prompt.operation, prompt.operation] },
  { ...prompt, operation: { ...prompt.operation, path: '/repo/swarm.yaml' } },
  { ...prompt, operation: { ...prompt.operation, evidence: ['forged'] } },
  { ...prompt, operation: { ...prompt.operation, step: 'other' } },
  { ...prompt, operation: { ...prompt.operation, model: 'other' } },
  { ...prompt, operation: { kind: 'model', model: 'other' } },
  { ...prompt, operation: { kind: 'stage', skip: ['review'] } },
  { ...prompt, operation: { kind: 'additional_prompt', text: '  ' } },
  { ...prompt, operation: { kind: 'additional_prompt', text: 'a'.repeat(16001) } },
  ...['/tmp/skill', '../skill', 'dir/skill', 'https://example.com/skill', '', 'skill.md'].map(
    (skill) => ({
      schemaVersion: 1,
      operation: { kind: 'skill_reference', skill },
    }),
  ),
  { ...prompt, operation: { kind: 'skill_reference', skill: 'ok', replaces: '../outside' } },
])('rejects malformed or overreaching output: %j', (value) => {
  expect(() => parseGenerationResponse(value)).toThrow('Invalid generation response structure');
});
