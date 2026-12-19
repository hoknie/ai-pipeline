import { expect, it } from 'vitest';
import { createClaudeParser } from '../../../src/feature/agents/clients/claude/parser.ts';
import { dispatch } from '../../../src/feature/runs/machine/index.ts';
import {
  emptyObservations,
  reduceObservation,
} from '../../../src/feature/runs/machine/observations/reduce.ts';
import { managedStep } from '../../../src/feature/runs/services/verification/operator/step.ts';
import { createRun, type NewRun } from '../../../src/feature/runs/types/index.ts';
import { input } from './unit-plan.helpers.ts';

it('P9-14: keeps partial token counters independent and does not resurrect invalidated evidence', () => {
  const { unitPlan, implementationContinuation, ...request } = input();
  const singleUnit: NonNullable<NewRun['singleUnit']> = {
    v: 1,
    stepId: 'code',
    unitId: 'one',
    planRevision: 'snapshot-revision',
    unitRevision: 'u1',
    inputRev: 'i1',
    budgetMs: 10000,
  };
  const state = createRun({
    ...request,
    config: {
      ...request.config,
      pipelines: request.config.pipelines.map((pipeline) => ({
        ...pipeline,
        steps: pipeline.steps.filter((step) => step.id !== 'plan'),
      })),
    },
    singleUnit,
    progressObservations: { v: 1 },
  });
  dispatch([state], 1200);
  const group = state.groups[0]!;
  const attempt = group.attempts.at(-1)!;
  expect(attempt.stepId).toBe('code');
  const obs = (attempt.observations = emptyObservations('usage-test'));
  const parser = createClaudeParser(true);
  const ingest = (line: unknown) => {
    parser.push(JSON.stringify(line));
    attempt.usage = parser.usage();
    for (const fact of parser.observations!())
      reduceObservation(obs, { epoch: obs.epoch, at: 1300 + fact.ordinal, fact });
  };
  const current = () => managedStep(state, group, 'code', attempt.seq, 2000)!;
  const counters = () => [current().time.inputTokens, current().time.outputTokens];

  expect(counters()).toEqual([null, null]);
  ingest({ type: 'assistant', message: { id: 'one', usage: { input_tokens: 4 } } });
  expect(attempt.usage).toEqual({ inputTokens: 4, outputTokens: 0 });
  expect(counters()).toEqual([4, null]);

  ingest({ type: 'result', usage: { input_tokens: 4, output_tokens: 0 } });
  expect(counters()).toEqual([4, 0]);
  ingest({ type: 'result', usage: { input_tokens: 0, output_tokens: 0 } });
  expect(counters()).toEqual([0, 0]);
  ingest({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'missing' }] } });
  expect(attempt.usage).not.toBeNull();
  expect(counters()).toEqual([null, null]);
  ingest({ type: 'unknown' });
  expect(counters()).toEqual([null, null]);
  ingest({ type: 'result', usage: { input_tokens: 0, output_tokens: 0 } });
  expect(counters()).toEqual([0, 0]);
  expect(current().planRevision).toBe('snapshot-revision');
});
