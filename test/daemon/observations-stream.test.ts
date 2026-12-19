import { describe, expect, it } from 'vitest';
import { harness, startRun, until } from './harness.ts';
import { CONFIG } from '../feature/runs/review/helpers.ts';
import type { ObservationsView } from '../../src/feature/runs/types/index.ts';
import { agentCalls, policy } from './implementation-continuation-helpers.ts';

const config = CONFIG.replace(
  'runtime: opencode, model: anthropic/sonnet',
  'runtime: claude, model: sonnet',
);
const assignment = {
  v: 1 as const,
  stepId: 'code',
  unitId: 'one',
  planRevision: 'p1',
  unitRevision: 'u1',
  inputRev: 'i1',
  budgetMs: 100000,
};
const begin = (id: number, name: string) => ({
  type: 'assistant',
  message: {
    content: [
      {
        type: 'tool_use',
        id: `tool-${id}`,
        name,
        input: { path: '/private/not-in-observations', secret: 'Bearer hidden' },
      },
    ],
  },
});
const end = (id: number) => ({
  type: 'user',
  message: {
    content: [{ type: 'tool_result', tool_use_id: `tool-${id}`, content: 'secret output' }],
  },
});

describe('synthetic 487-like CLI journal through a physical fake runtime', () => {
  it('keeps a long silent process unknown rather than calling wall minus tools inference', async () => {
    let time = 100;
    const h = await harness(
      config,
      {},
      { observationClock: { epoch: 'silent-process', now: () => time } },
    );
    try {
      h.script({ plan: [{}], code: [{ waitFor: h.gate('exit'), noReport: true }] });
      const created = await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        task: 'Long silent inference',
        singleUnit: assignment,
        progressObservations: { v: 1 },
      });
      const state = h.running.application.services.runs.states.get(created.runId);
      const g = state.groups[0]!;
      await until('silent runtime spawn', () =>
        g.attempts.some(
          (a) => a.stepId === 'code' && a.observations?.open.some((s) => s.kind === 'process'),
        ),
      );
      const a = g.attempts.find((a) => a.stepId === 'code')!;
      time = 600100;
      await h.call('cancel', { runId: created.runId });
      await until('physical exit after cancel', () => a.observations?.durations.process === 600000);
      const view = (await h.call('run_observations', {
        runId: created.runId,
        group: g.slug,
        attempt: a.seq,
      })) as ObservationsView;
      expect(view.observations!.durations.process).toBe(600000);
      expect(view.observations!.durations.inference).toBeUndefined();
      expect(view.observations!.durations.network).toBeUndefined();
      expect(view.observations!.progress).toEqual([]);
      expect(view.observations!.activity.stop).toBeGreaterThanOrEqual(1);
    } finally {
      await h.close();
    }
  }, 30000);

  it('P10-R06: 426 tool activities do not cause a false stall in enforce, even with unknown usage', async () => {
    let time = 100;
    const h = await harness(
      config.replace(
        '    feature:\n',
        '    feature:\n      continuation_envelope: { version: 1 }\n',
      ),
      {},
      { observationClock: { epoch: 'research', now: () => time } },
    );
    try {
      const cliEvents = [
        ...Array.from({ length: 426 }, (_, id) => [
          { event: begin(id, id < 187 ? 'Read' : id < 289 ? 'Edit' : 'Bash') },
          { event: end(id) },
        ]).flat(),
        {
          event: { type: 'result', usage: { input_tokens: 400, output_tokens: 20 } },
          waitFor: h.gate('totals'),
        },
      ];
      h.script({
        plan: [{}],
        code: [
          {
            cliEvents,
            waitFor: h.gate('exit'),
            noReport: true,
            usage: [{ id: 'm1', input: 400, output: 20 }],
          },
        ],
      });
      const created = await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        task: 'Synthetic 426 CLI calls',
        singleUnit: assignment,
        progressObservations: { v: 1 },
        implementationProgress: { v: 1, mode: 'enforce' },
        implementationContinuation: { ...policy, attemptTimeoutMs: policy.stepAgentMs },
      });
      const state = h.running.application.services.runs.states.get(created.runId);
      const g = state.groups[0]!;
      await until(
        'all 426 normalized calls',
        () =>
          g.attempts.some(
            (a) => a.stepId === 'code' && (a.observations?.watermark.claude ?? 0) >= 1146,
          ),
        20000,
      );
      const a = g.attempts.find((a) => a.stepId === 'code')!;
      await until(
        'all read/write activity persisted',
        () => a.observations?.activity.write === 102,
      );
      const args = { runId: created.runId, group: g.slug, attempt: a.seq };
      const view = (await h.call('run_observations', args)) as ObservationsView;
      expect(view.observations!.activity).toMatchObject({
        read: 187,
        write: 102,
      });
      // Tool-bearing assistant responses have no usage: their missing contribution
      // cannot be supplied by the earlier message's 400/20 (R26).
      expect(view.observations!.activity.input_tokens).toBeUndefined();
      expect(view.observations!.activity.output_tokens).toBeUndefined();
      expect(view.unknownFields).toEqual(expect.arrayContaining(['input_tokens', 'output_tokens']));
      expect(view.observations!.events).toHaveLength(128);
      expect(view.observations!.progress).toEqual([]);
      expect(view.decision).toBeUndefined();
      expect(view.observations!.durations.wait).toBeGreaterThanOrEqual(0);
      expect(view.unknownFields).toContain('inference');
      expect(view.unknownFields).toContain('compaction_advisory');
      expect(view.observations!.coverage).toBe('partial');
      expect(JSON.stringify(view)).not.toMatch(/private|Bearer|hidden|secret output/);
      expect(JSON.stringify(view.observations).length).toBeLessThanOrEqual(65536);
      expect(a.input.singleUnit?.unitId).toBe('one');
      expect(a.model).toBe('sonnet');
      const count = g.attempts.length;
      expect(await h.call('run_observations', args)).toEqual(view);
      expect(g.attempts).toHaveLength(count);
      time += 1_800_000;
      h.open('totals');
      await until(
        'direct final usage restores cumulative proof',
        () =>
          a.observations?.activity.input_tokens === 400 &&
          a.observations.activity.output_tokens === 20,
      );
      const confirmed = (await h.call('run_observations', args)) as ObservationsView;
      expect(confirmed.observations!.activity).toMatchObject({
        read: 187,
        write: 102,
        input_tokens: 400,
        output_tokens: 20,
      });
      expect(confirmed.unknownFields).not.toContain('input_tokens');
      expect(confirmed.unknownFields).not.toContain('output_tokens');
      expect(confirmed.decision).toBeUndefined();
      expect(g.status).toBe('running');
      expect(g.singleUnit?.admissions).toHaveLength(1);
      expect(agentCalls(h).map((call) => call.step)).toEqual(['plan', 'code']);
      await h.restart();
      const reopened = (await h.call('run_observations', args)) as ObservationsView;
      expect(reopened.observations!.activity).toMatchObject(confirmed.observations!.activity);
      expect(reopened.observations!.activity.stop).toBeGreaterThanOrEqual(1);
      expect(reopened.observations!.progress).toEqual([]);
      expect(reopened.observations!.open).toEqual([]);
    } finally {
      await h.close();
    }
  }, 30000);

  it('pairs nested/parallel foreground calls and distinguishes a missing end without inferring model time', async () => {
    const h = await harness(config);
    try {
      h.script({
        plan: [{}],
        code: [
          {
            cliEvents: [
              { event: begin(1, 'Bash') },
              { event: begin(2, 'Read') },
              { event: begin(3, 'Bash') },
              { event: end(2), waitFor: h.gate('inner') },
              { event: end(1) },
            ],
            waitFor: h.gate('exit'),
            noReport: true,
          },
        ],
      });
      const created = await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        task: 'Nested tool boundaries',
        singleUnit: assignment,
        progressObservations: { v: 1 },
      });
      const state = h.running.application.services.runs.states.get(created.runId);
      const g = state.groups[0]!;
      await until('three concurrent tools', () =>
        g.attempts.some((a) => a.observations?.open.filter((s) => s.kind === 'tool').length === 3),
      );
      h.open('inner');
      await until('two closed, one missing end', () =>
        g.attempts.some(
          (a) =>
            a.observations?.durations.tool !== undefined &&
            a.observations.open.filter((s) => s.kind === 'tool').length === 1,
        ),
      );
      const a = g.attempts.at(-1)!;
      const view = (await h.call('run_observations', {
        runId: created.runId,
        group: g.slug,
      })) as ObservationsView;
      expect(view.unknownFields).toContain('open_spans');
      expect(view.unknownFields).toContain('inference');
      expect(a.observations!.durations.wait).toBe(a.observations!.durations.tool);
      await h.restart();
      const restored = (await h.call('run_observations', {
        runId: created.runId,
        group: g.slug,
        attempt: a.seq,
      })) as ObservationsView;
      expect(restored.observations!.open).toEqual([]);
      expect(restored.observations!.gaps).toBeGreaterThan(0);
    } finally {
      await h.close();
    }
  }, 30000);
});
