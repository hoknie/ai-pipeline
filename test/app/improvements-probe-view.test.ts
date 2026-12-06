import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  probeView,
  verifyProbeLaunchInput,
} from '../../src/feature/runs/services/probes/details/helpers.ts';
import type { ProbeExperiment } from '../../src/feature/runs/types/index.ts';
import type { ProbeRunRequest, RunCreated } from '../../src/feature/runs/types/index.ts';
import type { AgentsService } from '../../src/feature/agents/services/index.ts';
import type { ConfigService } from '../../src/feature/swarm-config/services/index.ts';
import { RUNTIMES } from '../../src/feature/swarm-config/types/index.ts';
import { verifyProbeLaunchDependencies } from '../../src/feature/runs/services/probes/admitted/dependencies.ts';
import { createBatch } from '../../src/feature/runs/services/probes/create-batch.ts';
import { config, run } from '../feature/runs/helpers.ts';

function experiment(): ProbeExperiment {
  return {
    id: 'pr-x',
    repository: '/repo',
    sourceRun: 'source',
    sourceGroup: 'group-1',
    groupTitle: 'task',
    split: false,
    pipeline: 'feature',
    task: 'task 1',
    baseCommit: 'abc',
    provider: null,
    skip: [],
    candidates: ['baseline', 'improved'],
    repetitions: 2,
    budget: { maxRuns: 4, maxTokens: null },
    planned: 4,
    stopped: null,
    stopReason: null,
    runs: [
      { candidate: 'baseline', repetition: 1, runId: 'base-1' },
      { candidate: 'improved', repetition: 1, runId: 'candidate-1' },
    ],
    configs: { baseline: config(), improved: config() },
    createdAt: 0,
    proposalPath: null,
  };
}

describe('the public probe snapshot', () => {
  it('does not expose pinned configurations or mutate the stored experiment', async () => {
    const stored = experiment();
    const result = await probeView(
      {
        states: { lookup: () => undefined },
        check: vi.fn(),
        stats: {
          capture: vi.fn(),
          markProbes: vi.fn(),
          read: () => ({ attempts: [], wallMs: null }),
        },
        store: { load: () => stored, list: () => [stored], save: vi.fn(), writeProposal: vi.fn() },
      },
      stored,
    );
    expect(result.experiment).not.toHaveProperty('configs');
    expect(JSON.stringify(result)).not.toContain('configs');
    expect(stored.configs).toBeDefined();
  });

  it('keeps old comparison membership when a new pair is stored during its check', async () => {
    const stored = experiment();
    const states = new Map(
      stored.runs.map(({ runId }) => {
        const state = run(1, { id: runId });
        state.groups[0]!.status = 'merged';
        state.run.finishedAt = 1;
        return [runId, state];
      }),
    );
    let unblock!: () => void;
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    let checking!: () => void;
    const started = new Promise<void>((resolve) => {
      checking = resolve;
    });
    const check = vi.fn(async () => {
      checking();
      await blocked;
      return { applied: true, conflicts: [] };
    });
    const result = probeView(
      {
        states: { lookup: (id) => states.get(id) },
        check,
        stats: {
          capture: vi.fn(),
          markProbes: vi.fn(),
          read: () => ({ attempts: [], wallMs: null }),
        },
        store: {
          load: () => structuredClone(stored),
          list: () => [stored],
          save: vi.fn(),
          writeProposal: vi.fn(),
        },
      },
      stored,
    );
    await started;
    stored.runs.push(
      { candidate: 'baseline', repetition: 2, runId: 'base-2' },
      { candidate: 'improved', repetition: 2, runId: 'candidate-2' },
    );
    // Even state objects already looked up for later members must stay pinned to this read.
    states.get('candidate-1')!.groups[0]!.status = 'running';
    unblock();
    const view = await result;
    expect(view.experiment.runs).toHaveLength(2);
    expect(view.comparison.observations).toHaveLength(2);
    expect(view.comparison.observations.every((member) => member.finished)).toBe(true);
    expect(check).toHaveBeenCalledTimes(2);
    expect(stored.runs).toHaveLength(4);
    expect(view.proposalPath).toBeNull();
  });
});

describe('pinned automatic launch dependencies', () => {
  it('checks stored attachment bytes before each pair and applies effective skips to resolved configs', async () => {
    const source = run(1, { id: 'source' });
    source.run.skippedSteps = ['review'];
    source.run.attachments = [{ id: 'a1', fileName: 'task.md', size: 4, mediaType: 'text/plain' }];
    const pinned = experiment();
    pinned.automatic = true;
    pinned.pendingRuns = [];
    pinned.runs = [];
    pinned.groupTitle = source.groups[0]!.title;
    pinned.skip = ['review'];
    pinned.input = {
      groupTitle: source.groups[0]!.title,
      split: false,
      provider: null,
      number: source.run.number,
      skip: ['review'],
      attachments: structuredClone(source.run.attachments),
      attachmentDigests: { a1: createHash('sha256').update('same').digest('hex') },
      skills: [],
    };
    let bytes = Buffer.from('same');
    const catalog = Object.fromEntries(
      RUNTIMES.map((runtime) => [runtime, { skills: [] as { name: string; file: string }[] }]),
    );
    const dependencies = {
      attachments: { materialize: vi.fn(), read: vi.fn(async () => bytes) },
      agents: { catalog: () => catalog } as unknown as AgentsService,
      config: { home: () => '/home' } as unknown as ConfigService,
    };
    const createProbe = vi.fn(
      async (request: ProbeRunRequest) => ({ runId: request.runId! }) as RunCreated,
    );
    const verify = (experiment: ProbeExperiment) =>
      verifyProbeLaunchDependencies(experiment, source, dependencies);
    const states = { lookup: () => source };
    await createBatch(
      { createProbe },
      states,
      pinned,
      [
        { candidate: 'baseline', repetition: 1 },
        { candidate: 'improved', repetition: 1 },
      ],
      source,
      vi.fn(),
      verify,
    );
    expect(createProbe).toHaveBeenCalledTimes(2);
    expect(
      createProbe.mock.calls[0]![0].config!.pipelines[0]!.steps.map((step) => step.id),
    ).not.toContain('review');
    expect(pinned.configs!.baseline!.pipelines[0]!.steps.map((step) => step.id)).toContain(
      'review',
    );
    bytes = Buffer.from('evil'); // Same id, name and size: only the original stored bytes changed.
    await expect(
      createBatch(
        { createProbe },
        states,
        pinned,
        [{ candidate: 'baseline', repetition: 2 }],
        source,
        vi.fn(),
        verify,
      ),
    ).rejects.toThrow('pinned attachment');
    expect(createProbe).toHaveBeenCalledTimes(2);
    bytes = Buffer.from('same');
    catalog.claude!.skills.push({ name: 'shadowing-skill', file: '/new/SKILL.md' });
    await expect(
      createBatch(
        { createProbe },
        states,
        pinned,
        [{ candidate: 'baseline', repetition: 2 }],
        source,
        vi.fn(),
        verify,
      ),
    ).rejects.toThrow('skill manifest');
    expect(createProbe).toHaveBeenCalledTimes(2);
  });

  it('refuses mutated attachments, skips and skill contents before another pair is launched', () => {
    const directory = mkdtempSync(join(tmpdir(), 'aip-probe-input-'));
    try {
      const path = join(directory, 'SKILL.md');
      writeFileSync(path, 'original skill');
      const source = run(1, { id: 'source' });
      const pinned = experiment();
      pinned.automatic = true;
      pinned.groupTitle = source.groups[0]!.title;
      pinned.input = {
        groupTitle: source.groups[0]!.title,
        split: false,
        provider: source.run.provider,
        number: source.run.number,
        skip: [],
        attachments: [],
        skills: [{ path, digest: createHash('sha256').update('original skill').digest('hex') }],
      };
      expect(() => verifyProbeLaunchInput(pinned, source)).not.toThrow();
      source.run.attachments.push({ id: 'new', fileName: 'new', size: 1, mediaType: 'text/plain' });
      expect(() => verifyProbeLaunchInput(pinned, source)).toThrow('source input');
      source.run.attachments = [];
      source.run.skippedSteps.push('review');
      expect(() => verifyProbeLaunchInput(pinned, source)).toThrow('source input');
      source.run.skippedSteps = [];
      writeFileSync(path, 'changed skill');
      expect(() => verifyProbeLaunchInput(pinned, source)).toThrow('pinned skill');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
