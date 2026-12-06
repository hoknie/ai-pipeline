import { describe, expect, it, vi } from 'vitest';
import { verifyPhysicalProbeInput } from '../../../src/feature/runs/services/probes/admitted/physical-start.ts';
import { verifyProbeSide } from '../../../src/feature/runs/services/probes/admitted/side.ts';
import { guardProbeInput } from '../../../src/feature/runs/services/effects/prepare/probe-input.ts';
import { runtimeProblem } from '../../../src/feature/runs/services/effects/runtime-check.ts';
import { ActionRunner } from '../../../src/feature/runs/services/effects/actions.ts';
import type { RunningAgents } from '../../../src/feature/runs/services/effects/running.ts';
import type { EffectDependencies } from '../../../src/feature/runs/services/effects/context.ts';
import type { ProbeExperiment, ProbeStore } from '../../../src/feature/runs/types/index.ts';
import { RUNTIMES } from '../../../src/feature/swarm-config/types/index.ts';
import { transition, type Event } from '../../../src/feature/runs/machine/index.ts';
import type { RunState } from '../../../src/feature/runs/types/index.ts';
import { CONFIG_TEXT, group, run, step } from './helpers.ts';

function fixture(configText = CONFIG_TEXT) {
  const source = run(1, { id: 'source', configText });
  const state = run(1, { id: 'probe', probeOf: 'source', autoDeliver: false, configText });
  state.run.origin = 'experiment';
  const experiment: ProbeExperiment = {
    id: 'experiment',
    repository: '/repo',
    sourceRun: 'source',
    sourceGroup: 'group-1',
    groupTitle: 'Group 1',
    split: false,
    pipeline: 'feature',
    task: 'task 1',
    baseCommit: 'abc',
    provider: null,
    skip: [],
    candidates: ['default'],
    repetitions: 1,
    budget: { maxRuns: 1, maxTokens: null },
    planned: 1,
    stopped: null,
    stopReason: null,
    runs: [{ runId: 'probe', candidate: 'default', repetition: 1 }],
    pendingRuns: [],
    createdAt: 1,
    proposalPath: null,
    automatic: true,
    configs: { default: structuredClone(source.run.config) },
    input: {
      groupTitle: 'Group 1',
      split: false,
      provider: null,
      skip: [],
      attachments: [],
      number: 1,
      skills: [],
    },
  };
  let reason: string | null = null;
  const store = { list: () => [experiment], save: vi.fn() } as unknown as ProbeStore;
  const dependencies = {
    attachments: {},
    config: { home: () => '/home' },
    agents: { catalog: () => Object.fromEntries(RUNTIMES.map((name) => [name, { skills: [] }])) },
    queue: { automaticProbeHold: vi.fn(() => reason) },
  } as unknown as Parameters<typeof verifyPhysicalProbeInput>[3];
  const verify = () =>
    verifyPhysicalProbeInput(state, store, { lookup: () => source }, dependencies);
  return {
    source,
    state,
    experiment,
    store,
    dependencies,
    verify,
    hold: (value: string | null) => {
      reason = value;
    },
  };
}

describe('physical automatic probe issuance', () => {
  it.each(['hold', 'drift'])(
    'guards before_split command actions against %s before touching a tree',
    async (mode) => {
      const text = CONFIG_TEXT.replace(
        '  pipelines:',
        `  actions:
    prepare: { run: "echo must-not-spawn" }
  stages:
    before_split: [prepare]
  pipelines:`,
      );
      const splitText = text.replace(
        '    feature:',
        '    feature:\n      split: { specialist: plan, max_groups: 3 }',
      );
      const f = fixture(splitText);
      f.state.actions = run(1, { configText: splitText, split: true }).actions;
      const effect = step(f.state)[0]!;
      expect(effect.kind).toBe('run_action');
      if (mode === 'hold') f.hold('off');
      else f.state.run.config.actions[0]!.run = 'echo changed';
      const verifyProbeInput = vi.fn(f.verify);
      const dependencies = {
        verifyProbeInput,
        context: {
          apply: async (_state: RunState, event: Event) => {
            transition(f.state, event, 2000);
          },
        },
      } as unknown as EffectDependencies;
      const runner = new ActionRunner(dependencies, {} as RunningAgents);
      if (effect.kind !== 'run_action') throw new Error('expected command');
      await runner.run(f.state, effect.group, effect.seq);
      expect(verifyProbeInput).toHaveBeenCalledOnce();
      const action = f.state.actions[0]!;
      if (mode === 'hold') {
        expect(action.status).toBe('queued');
        expect(action.attempts).toEqual([]);
      } else {
        expect(action.attempts[0]!.reason).toMatchObject({ kind: 'spawn', probeInput: true });
      }
    },
  );
  it.each(['queue stopped', 'paused', 'off', 'project disabled', 'provider unavailable'])(
    'rechecks %s after asynchronous dependency lookup and keeps work queued',
    async (reason) => {
      const f = fixture();
      step(f.state);
      const pending = structuredClone(group(f.state).attempts[0]!.unspawnedPending);
      let release!: () => void;
      const lookup = new Promise<void>((resolve) => {
        release = resolve;
      });
      f.experiment.input!.attachments = [
        { id: 'a', fileName: 'a', size: 0, mediaType: 'text/plain' },
      ];
      f.experiment.input!.attachmentDigests = {
        a: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      };
      f.source.run.attachments = f.experiment.input!.attachments;
      f.state.run.attachments = f.experiment.input!.attachments;
      f.dependencies.attachments.read = async () => {
        await lookup;
        return Buffer.alloc(0);
      };
      const effects = {
        verifyProbeInput: f.verify,
        context: {
          apply: async (_state: RunState, event: Event) => {
            transition(f.state, event, 2000);
          },
        },
      } as unknown as EffectDependencies;
      const checking = guardProbeInput(effects, f.state, {
        run: 'probe',
        group: 'group-1',
        seq: 1,
      });
      f.hold(reason);
      release();
      expect(await checking).toBe(false);
      expect(group(f.state).status).toBe('queued');
      expect(group(f.state).attempts).toEqual([]);
      expect(group(f.state).pending).toEqual(pending);
      expect(f.experiment.waiting).toBe(reason);
      expect(f.state.run.finishedAt).toBeNull();
      f.hold(null);
      await expect(f.verify()).resolves.toBeUndefined();
      expect(step(f.state)).toContainEqual(expect.objectContaining({ kind: 'start_attempt' }));
    },
  );

  it('accepts the pinned side with delivery disabled for probes', async () => {
    await expect(fixture().verify()).resolves.toBeUndefined();
  });

  it.each(['variant', 'skip', 'config'])(
    'rejects mutable %s drift of the exact member',
    (field) => {
      const f = fixture();
      if (field === 'variant') f.state.run.variant = 'another';
      if (field === 'skip') f.state.run.skippedSteps.push('plan');
      if (field === 'config') f.state.run.config.runtimes.claude.env.NEW = 'changed';
      expect(() => verifyProbeSide(f.state, f.experiment)).toThrow('side changed');
    },
  );

  it('does not let a renamed member select another side', () => {
    const f = fixture();
    f.experiment.configs!.other = structuredClone(f.state.run.config);
    f.state.run.variant = 'other';
    expect(() => verifyProbeSide(f.state, f.experiment)).toThrow('side changed');
  });

  it('checks live runtime enablement but resolves the pinned command, arguments and env', () => {
    const f = fixture();
    const pinned = f.state.run.config.runtimes;
    pinned.claude.command = '/bin/sh';
    pinned.claude.args = ['pinned'];
    pinned.claude.env = { PIN: 'value' };
    const live = structuredClone(pinned);
    live.claude.command = '/not-the-pinned-command';
    const runtimeFor = vi.fn((_name, settings) => ({ executable: settings.claude.command }));
    const dependencies = {
      config: { runtimeSettings: () => live },
      agents: { isEnabled: () => true, runtimeFor },
      environment: {},
    } as unknown as EffectDependencies;
    expect(runtimeProblem(dependencies, '/repo', 'claude', pinned)).toBeNull();
    expect(runtimeFor).toHaveBeenCalledWith('claude', pinned);
    expect(runtimeFor.mock.calls[0]![1].claude).toMatchObject({
      args: ['pinned'],
      env: { PIN: 'value' },
    });
  });
});
