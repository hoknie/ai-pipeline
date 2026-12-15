import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AnalyzerPort } from '../../src/feature/improvements/ports/index.ts';
import type {
  AnalyzerRequest,
  ImprovementState,
} from '../../src/feature/improvements/types/index.ts';
import type { ImprovementSettingsView } from '../../src/presentation/ipc/contract/index.ts';
import { finish, group, run, step } from '../feature/runs/helpers.ts';
import { terminalFacts } from '../../src/app/improvements/history.ts';
import { GenerationService } from '../../src/feature/improvements/services/generation/service.ts';
import { harness, PIPELINE_CONFIG, until, type Harness } from './harness.ts';

let current: Harness | null = null;
afterEach(async () => {
  await current?.close();
  current = null;
  vi.restoreAllMocks();
});

type Mode = 'off' | 'proposals' | 'automatic_probes';
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function response(input: AnalyzerRequest) {
  const facts = input.facts as { sourceId: string; rootId: string }[];
  expect(new Set(facts.map((fact) => fact.rootId)).size).toBe(2);
  return {
    response: {
      patternId: input.patternId,
      sourceIds: facts.map((fact) => fact.sourceId),
      hypothesis: 'Require verification evidence in the review instruction before rejecting work',
      target: { pipeline: 'feature', step: 'review', changeKind: 'additional_prompt' },
      predictedSignal: { code: 'review_return', direction: 'decrease' },
    },
    cost: 0.1,
    tokens: 20,
  };
}

function analyzer() {
  return {
    guarantee: vi.fn(() => ({
      model: 'sonnet',
      upperBound: 1,
      upperBoundTokens: 100,
      timeoutMs: 1000,
      guaranteed: true,
    })),
    analyze: vi.fn<AnalyzerPort['analyze']>(async (input) => response(input)),
  };
}

async function policy(h: Harness, mode: Mode) {
  await h.call('repository_add', { path: h.repo });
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
          analysis: { cost: 10, tokens: 1000, per_attempt_cost: 1, per_attempt_tokens: 100 },
          generation: { cost: 10, tokens: 1000, per_attempt_cost: 1, per_attempt_tokens: 100 },
        },
      }),
    ).toMatchObject({ ok: true });
  }
}

/** Persist real report/attempt forms without running an extra agent just to build history. */
function seed(h: Harness) {
  const now = Date.now();
  for (const id of ['source-one', 'source-two']) {
    const state = run(1, { id, now: now - 100 });
    state.run.repository = h.repo;
    state.run.origin = 'ordinary';
    // Use the harness pipeline, so the hypothesis names a real configured target.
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

function states(h: Harness): ImprovementState[] {
  return h.running.application.services.improvements.state.list({ repository: h.repo }).items;
}

function rows(h: Harness, table: string) {
  return h.running.application.database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
}

describe('daemon recurring-problem discovery', () => {
  it('runs the timer but never calls an analyzer or spends while off, and stops the timer', async () => {
    const fake = analyzer();
    const h = (current = await harness(
      PIPELINE_CONFIG,
      { EXPERIMENTAL_IMPROVEMENTS: '1' },
      { improvementAnalyzer: fake },
    ));
    await policy(h, 'off');
    seed(h);
    const ticks = vi.spyOn(h.running.application.services.improvements.discovery, 'tick');
    await until('two background discovery passes', () => ticks.mock.calls.length >= 2);
    expect(fake.analyze).not.toHaveBeenCalled();
    expect(fake.guarantee).not.toHaveBeenCalled();
    expect(states(h)).toEqual([]);
    expect(rows(h, 'improvement_agent_budgets')).toEqual([]);
    await h.close();
    current = null;
    const stoppedAt = ticks.mock.calls.length;
    await pause(1100);
    expect(ticks).toHaveBeenCalledTimes(stoppedAt);
    expect(fake.analyze).not.toHaveBeenCalled();
  });

  it('discovers independent history on the timer and saves only a hypothesis in proposals', async () => {
    const fake = analyzer();
    const h = (current = await harness(
      PIPELINE_CONFIG,
      { EXPERIMENTAL_IMPROVEMENTS: '1' },
      { improvementAnalyzer: fake },
    ));
    await policy(h, 'proposals');
    seed(h);
    await until('timer-created hypothesis', () => states(h)[0]?.stage === 'hypothesis');
    expect(fake.analyze).toHaveBeenCalledTimes(1);
    const saved = states(h)[0]!;
    expect(saved.entities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'hypothesis',
          sourceRootIds: ['source-one', 'source-two'],
          target: { pipeline: 'feature', step: 'review', changeKind: 'additional_prompt' },
        }),
      ]),
    );
    expect(rows(h, 'improvement_intents')).toEqual([]);
    expect(rows(h, 'improvement_agent_budgets')).toHaveLength(1);
    await h.restart();
    await h.running.application.services.improvements.discovery.tick();
    expect(states(h)).toEqual([saved]);
    expect(fake.analyze).toHaveBeenCalledTimes(1);
    expect(rows(h, 'improvement_intents')).toEqual([]);
  });

  it('delivers an automatic hypothesis once with durable identity across restart and rescans', async () => {
    // This test owns the handoff boundary, not the generation runtime. Without a bounded
    // generator the next dispatcher correctly fails immediately instead of staying generating.
    vi.spyOn(GenerationService.prototype, 'dispatch').mockResolvedValue(undefined);
    const fake = analyzer();
    const h = (current = await harness(
      PIPELINE_CONFIG,
      { EXPERIMENTAL_IMPROVEMENTS: '1' },
      { improvementAnalyzer: fake },
    ));
    await policy(h, 'automatic_probes');
    seed(h);
    await until(
      'automatic candidate-preparation handoff',
      () => states(h)[0]?.stage === 'generating',
    );
    const saved = states(h)[0]!;
    const detail = () =>
      h.running.application.services.improvements.state.show({ repository: h.repo, id: saved.id });
    const before = detail();
    const intents = rows(h, 'improvement_intents');
    expect(intents).toHaveLength(2);
    expect(before.history.filter((event) => event.event.type === 'generate')).toHaveLength(1);
    expect(fake.analyze).toHaveBeenCalledTimes(1);
    await h.restart();
    // A fresh timer pass also re-reads source history, not merely a replay of the inbox.
    await pause(1100);
    await h.running.application.services.improvements.discovery.tick();
    expect(states(h)).toEqual([saved]);
    expect(detail()).toEqual(before);
    expect(rows(h, 'improvement_intents')).toEqual(intents);
    expect(rows(h, 'improvement_agent_budgets')).toHaveLength(1);
    expect(fake.analyze).toHaveBeenCalledTimes(1);
    expect(h.running.application.services.improvements.handoff.dispatch()).toBe(0);
  });

  it('rechecks a downgrade before transferring an already saved automatic hypothesis', async () => {
    const fake = analyzer();
    const h = (current = await harness(
      PIPELINE_CONFIG,
      { EXPERIMENTAL_IMPROVEMENTS: '1' },
      { improvementAnalyzer: fake },
    ));
    const hold = vi
      .spyOn(h.running.application.services.improvements.handoff, 'dispatch')
      .mockReturnValue(0);
    await policy(h, 'automatic_probes');
    seed(h);
    await until('saved hypothesis before transfer', () => states(h)[0]?.stage === 'hypothesis');
    expect(rows(h, 'improvement_intents')).toHaveLength(1);
    await policy(h, 'proposals');
    hold.mockRestore();
    expect(h.running.application.services.improvements.handoff.dispatch()).toBe(0);
    expect(states(h)[0]?.stage).toBe('hypothesis');
    await h.restart();
    await h.running.application.services.improvements.discovery.tick();
    expect(states(h)[0]?.stage).toBe('hypothesis');
    expect(rows(h, 'improvement_intents')).toHaveLength(1);
    expect(fake.analyze).toHaveBeenCalledTimes(1);
  });

  it('aborts and drains in-flight analysis before closing the daemon', async () => {
    const fake = analyzer();
    let signal: AbortSignal | undefined;
    let drained = false;
    fake.analyze.mockImplementation(async (input, abort) => {
      signal = abort;
      await new Promise<void>((resolve) =>
        abort.addEventListener('abort', () => resolve(), { once: true }),
      );
      drained = true;
      return response(input);
    });
    const h = (current = await harness(
      PIPELINE_CONFIG,
      { EXPERIMENTAL_IMPROVEMENTS: '1' },
      { improvementAnalyzer: fake },
    ));
    await policy(h, 'proposals');
    seed(h);
    await until('in-flight bounded analyzer', () => signal !== undefined);
    await h.close();
    current = null;
    expect(signal!.aborted).toBe(true);
    expect(drained).toBe(true);
    expect(fake.analyze).toHaveBeenCalledTimes(1);
  });
});
