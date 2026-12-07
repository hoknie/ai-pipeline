import { expect, vi } from 'vitest';
import type { AnalyzerPort, GeneratorPort } from '../../src/feature/improvements/ports/index.ts';
import type { ImprovementState } from '../../src/feature/improvements/types/index.ts';
import type { ImprovementSettingsView } from '../../src/presentation/ipc/contract/index.ts';
import { terminalFacts } from '../../src/app/improvements/history.ts';
import { finish, group, run, step } from '../feature/runs/helpers.ts';
import { git, until, type Harness } from './harness.ts';

export const DECISION_PROMPT = 'Require verification evidence before rejecting work';
export const DECISION_CONFIG = `swarm:
  max: 3
  specialists:
    coder: { name: Coder, model: sonnet }
    reviewer: { name: Reviewer, permissions: read, model: sonnet }
  pipelines:
    feature:
      steps:
        - { id: code, specialist: coder }
        - { id: review, specialist: reviewer, on_reject: { goto: code, max_rounds: 2 } }
`;

const guarantee = () => ({
  model: 'sonnet',
  upperBound: 1,
  upperBoundTokens: 100,
  timeoutMs: 1000,
  guaranteed: true,
});

export function decisionAgents() {
  const improvementAnalyzer = {
    guarantee: vi.fn(guarantee),
    analyze: vi.fn<AnalyzerPort['analyze']>(async (input) => ({
      response: {
        patternId: input.patternId,
        sourceIds: (input.facts as { sourceId: string }[]).map((fact) => fact.sourceId),
        hypothesis: 'Require evidence in the review instruction',
        target: { pipeline: 'feature', step: 'review', changeKind: 'additional_prompt' },
        predictedSignal: { code: 'review_return', direction: 'decrease' },
      },
      cost: 0.1,
      tokens: 20,
    })),
  };
  const improvementGenerator = {
    guarantee: vi.fn(guarantee),
    generate: vi.fn<GeneratorPort['generate']>(async () => ({
      response: {
        schemaVersion: 1 as const,
        operation: { kind: 'additional_prompt' as const, text: DECISION_PROMPT },
      },
      cost: 0.1,
      tokens: 20,
    })),
  };
  return { improvementAnalyzer, improvementGenerator };
}

export async function decisionPolicy(
  h: Harness,
  mode: 'automatic_probes' | 'proposals' = 'automatic_probes',
  cooldown = 86400,
) {
  await h.call('repository_add', { path: h.repo });
  const budget = { cost: 10, tokens: 1000, per_attempt_cost: 1, per_attempt_tokens: 100 };
  for (const scope of ['global', 'project'] as const) {
    const address = scope === 'global' ? { scope } : { scope, repository: h.repo };
    const before = (await h.call('improvement_settings_get', address)) as ImprovementSettingsView;
    expect(
      await h.call('improvement_settings_set', {
        ...address,
        expectedRevision: before.revision,
        patch: {
          mode,
          projects: [h.repo],
          pipelines: ['feature'],
          changes: ['additional_prompt'],
          agent: 'claude',
          model: 'sonnet',
          min_roots: 2,
          analysis_period: 1,
          cooldown,
          analysis: budget,
          generation: budget,
        },
      }),
    ).toMatchObject({ ok: true });
  }
}

export const decisionStates = (h: Harness): ImprovementState[] =>
  h.running.application.services.improvements.state.list({ repository: h.repo }).items;

/** Ordinary independent history; the recommendation below still runs all twelve real probes. */
export function decisionHistory(h: Harness) {
  const now = Date.now();
  for (const id of ['decision-source-one', 'decision-source-two']) {
    const state = run(1, { id, now: now - 100 });
    state.run.repository = h.repo;
    state.run.origin = 'ordinary';
    state.run.baseCommit = git(h.repo, 'rev-parse', 'HEAD');
    state.run.config = h.running.application.services.config.load(h.repo);
    step(state, now - 90);
    finish(state, 'done', { now: now - 80 });
    step(state, now - 70);
    finish(state, 'rejected', { now: now - 60 });
    group(state).status = 'failed';
    state.run.finishedAt = now - 50;
    expect(terminalFacts(state)).toHaveLength(1);
    h.running.application.services.runs.states.add(state);
    h.running.application.services.runs.states.write(state);
  }
}

export async function decisionRecommendation(h: Harness) {
  // The executor issues baseline before candidate in every pair. An empty baseline has
  // check.applied=false; the candidate merges a change and has check.applied=true. This
  // exercises the real Harness comparison rather than fabricating a positive evaluation.
  h.script({
    code: Array.from({ length: 12 }, (_, index) =>
      index % 2 === 0
        ? { verdict: 'done' }
        : { write: { 'decision-result.txt': 'verified candidate\n' } },
    ),
    review: [{ verdict: 'done' }],
  });
  decisionHistory(h);
  await h.call('queue_settings', { repository: h.repo, autopilot: true, parallel: 2 });
  return waitDecisionRecommendation(h);
}

export async function waitDecisionRecommendation(h: Harness) {
  await until(
    'six strictly winning pairs to produce a recommendation',
    () => {
      const state = decisionStates(h)[0];
      if (state && ['failed', 'unsafe', 'insufficient', 'stale'].includes(state.stage))
        throw new Error(`Recommendation concluded: ${JSON.stringify(state)}`);
      return state?.stage === 'awaiting_decision';
    },
    60_000,
  ).catch((error) => {
    throw new Error(
      `${error}\n${JSON.stringify({
        states: decisionStates(h).map(({ id, stage, reason }) => ({ id, stage, reason })),
        probes: (
          h.running.application.database
            .prepare('SELECT id FROM runs WHERE probe_of IS NOT NULL')
            .all() as { id: string }[]
        ).map(({ id }) => {
          const state = h.running.application.services.runs.states.get(id);
          return { id, groups: state.groups };
        }),
      })}`,
    );
  });
  const state = decisionStates(h)[0]!;
  expect(state.evaluation?.outcome).toBe('positive');
  expect(state.entities.filter((entity) => entity.kind === 'proposal')).toHaveLength(1);
  expect(
    h.running.application.database
      .prepare('SELECT COUNT(*) AS n FROM runs WHERE probe_of IS NOT NULL')
      .get(),
  ).toEqual({ n: 12 });
  return state;
}
