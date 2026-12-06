import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { decisionComparison } from '../../../src/app/improvements/automation/decision-comparison.ts';
import {
  candidateSnapshot,
  parseConfig,
} from '../../../src/feature/swarm-config/services/index.ts';
import type { DecisionBinding } from '../../../src/feature/improvements/types/decisions.ts';
import type { RunsServices } from '../../../src/feature/runs/services/index.ts';
import { probePlanFingerprint } from '../../../src/feature/improvements/services/index.ts';
import {
  applySkip,
  createRun,
  probeInputKeys,
  probeKey,
} from '../../../src/feature/runs/types/index.ts';

function childRunId(experiment: string, candidate: string, repetition: number) {
  const key = JSON.stringify([experiment, candidate, repetition]);
  return `p${createHash('sha256').update(key).digest('hex').slice(0, 30)}`;
}

function fixture(split = false, skip: string[] = []) {
  const config = parseConfig(`swarm:
  specialists:
    reviewer: { name: Reviewer }
  pipelines:
    task:
      ${split ? 'split: { specialist: reviewer, max_groups: 3 }' : ''}
      steps:
        - { id: code, specialist: reviewer }
        - { id: review, specialist: reviewer }
`);
  config.delivery.auto = true;
  const changed = structuredClone(config);
  changed.pipelines[0]!.steps[1]!.additionalPrompt = 'Check boundaries';
  const baseline = {
    variant: 'default',
    config: candidateSnapshot(config),
    digest: '',
  };
  const candidate = {
    variant: 'candidate',
    config: candidateSnapshot(changed),
    digest: '',
  };
  const plan = {
    rootRunId: 'root',
    sourceGroup: 'group',
    input: {
      groupTitle: 'Title',
      split,
      provider: null,
      skip,
      attachments: [],
      attachmentDigests: {},
      number: 1,
      skills: [],
    },
    task: 'task',
    baseCommit: 'base',
    repetitions: 6,
    baseline,
    candidate,
  };
  const stored = {
    id: 'pr-one',
    repository: '/project',
    pipeline: 'task',
    sourceRun: 'root',
    sourceGroup: plan.sourceGroup,
    input: structuredClone(plan.input),
    groupTitle: plan.input.groupTitle,
    split: plan.input.split,
    provider: plan.input.provider,
    skip: [...skip],
    planFingerprint: probePlanFingerprint(['/project', 'task', plan.rootRunId, plan]),
    task: 'task',
    baseCommit: 'base',
    repetitions: 6,
    candidates: ['default', 'candidate'],
    configs: {
      default: JSON.parse(baseline.config),
      candidate: JSON.parse(candidate.config),
    },
    planned: 12,
    stopped: null,
    waiting: null,
    runs: Array.from({ length: 12 }, (_, i) => ({
      candidate: i % 2 ? 'candidate' : 'default',
      repetition: Math.floor(i / 2) + 1,
      runId: childRunId('pr-one', i % 2 ? 'candidate' : 'default', Math.floor(i / 2) + 1),
    })),
  };
  const observations = stored.runs.map((run) => ({
    ...run,
    input: probeInputKeys(
      createRun({
        id: run.runId,
        number: stored.input.number,
        now: 1,
        dirtyWarning: false,
        repository: stored.repository,
        pipeline: stored.pipeline,
        provider: stored.provider,
        baseCommit: stored.baseCommit,
        variant: run.candidate,
        config: applySkip(
          stored.configs[run.candidate as keyof typeof stored.configs],
          stored.pipeline,
          skip,
        ),
        configIsResolved: true,
        autoDeliver: false,
        attachments: stored.input.attachments,
        split,
        groups: [{ title: stored.groupTitle, task: stored.task }],
      }),
    ),
    finished: true,
    error: null,
    outsideChanges: 0,
    summary: {
      runId: run.runId,
      task: 'task',
      baseCommit: 'base',
      allGroupsMerged: true,
      check: { applied: run.candidate === 'candidate', conflicts: 0, error: null },
      outsideChanges: 0,
      reviewerAttempts: [],
      denials: 0,
      cost: null,
      wallMs: null,
      attemptDurationMs: null,
      inputTokens: 1,
      outputTokens: 1,
    },
  }));
  const comparison = {
    status: 'ready',
    observations,
    winner: 'candidate',
    reason: 'six wins',
    spent: { runs: 12, tokens: 24 },
    versus: [
      { candidate: 'candidate', sameInput: true, wins: 6, losses: 0, ties: 0, pValue: 0.03125 },
    ],
  };
  const runs = {
    probes: {
      find: vi.fn(() => stored),
      show: vi.fn(async () => ({ experiment: stored, comparison })),
      decisionSnapshot: vi.fn(async () => ({ experiment: stored, comparison })),
    },
  } as unknown as RunsServices;
  const binding = {
    repository: '/project',
    pipeline: 'task',
    plan,
    experiment: { runExperimentId: 'pr-one' },
    candidate: { baseSnapshot: baseline.config, resultSnapshot: candidate.config },
  } as unknown as DecisionBinding;
  return { binding, stored, comparison, observations, runs, port: decisionComparison(runs) };
}

describe('decision experiment owner verification', () => {
  it('uses only the current owner snapshot for admission, never independent find/result/show reads', async () => {
    const f = fixture();
    const cancelled = { ...structuredClone(f.stored), stopped: 'cancelled' };
    vi.mocked(f.runs.probes.decisionSnapshot).mockResolvedValue({
      experiment: cancelled,
      comparison: f.comparison,
    } as never);
    expect(await f.port.verify(f.binding)).toMatchObject({ finished: false });
    expect(f.runs.probes.find).not.toHaveBeenCalled();
    expect(f.runs.probes.show).not.toHaveBeenCalled();
    expect(f.runs.probes.decisionSnapshot).toHaveBeenCalledOnce();
  });
  it('binds the launched no-delivery configuration with pinned task skips, not the unmodified plan config', async () => {
    const f = fixture(false, ['code']);
    expect(f.stored.configs.default.delivery.auto).toBe(true);
    expect(f.observations[0]!.input.config).not.toBe(
      probeKey({ variant: 'default', config: f.stored.configs.default }),
    );
    expect(await f.port.verify(f.binding)).toMatchObject({ allPairsStrictlyBetter: true });
    for (const observation of f.observations) {
      observation.input.config = probeKey({
        variant: observation.candidate,
        config: f.stored.configs[observation.candidate as keyof typeof f.stored.configs],
      });
    }
    await expect(f.port.verify(f.binding)).rejects.toThrow('observations');
  });
  it.each([false, true])(
    'admits six strict safe wins from pinned snapshots (split=%s)',
    async (split) => {
      const f = fixture(split);
      expect(await f.port.verify(f.binding)).toMatchObject({
        finished: true,
        outcome: 'positive',
        winner: 'candidate',
        decisivePairs: 6,
        pValue: 0.03125,
        allPairsStrictlyBetter: true,
        allChecksKnown: true,
      });
    },
  );
  it.each([
    'snapshot',
    'candidate',
    'scope',
    'task',
    'base',
    'variant',
    'group',
    'input',
    'fingerprint',
    'plan',
    'missing-input',
  ])('refuses substituted %s', async (kind) => {
    const f = fixture();
    if (kind === 'snapshot') f.stored.configs.candidate = { version: 'forged' };
    if (kind === 'candidate') f.binding.candidate.resultSnapshot = '{"version":"untested"}';
    if (kind === 'scope') f.stored.repository = '/other';
    if (kind === 'task') f.stored.task = 'other';
    if (kind === 'base') f.stored.baseCommit = 'other';
    if (kind === 'variant') f.stored.candidates[1] = 'other';
    if (kind === 'group') f.stored.sourceGroup = 'other';
    if (kind === 'input')
      f.stored.input.skills.push({ path: '/skill', digest: 'changed' } as never);
    if (kind === 'fingerprint') f.stored.planFingerprint = 'forged';
    if (kind === 'plan') f.binding.plan.input!.number++;
    if (kind === 'missing-input') delete f.binding.plan.input;
    await expect(f.port.verify(f.binding)).rejects.toThrow('snapshots');
  });
  it.each(['unknown', 'tie', 'unsafe', 'unfinished'])(
    'does not authorize %s evidence',
    async (kind) => {
      const f = fixture();
      if (kind === 'unknown') f.observations[1]!.summary.check.applied = null as never;
      if (kind === 'tie') f.observations[0]!.summary.check.applied = true;
      if (kind === 'unsafe') f.observations[1]!.summary.outsideChanges = 1;
      if (kind === 'unfinished') f.observations[1]!.finished = false;
      const result = await f.port.verify(f.binding);
      expect(result.allPairsStrictlyBetter).toBe(false);
    },
  );
  it('refuses a stopped experiment even if its completed pairs favor the candidate', async () => {
    const f = fixture();
    f.stored.stopped = 'cancelled' as never;
    expect((await f.port.verify(f.binding)).finished).toBe(false);
  });
  it.each(['context', 'config'] as const)(
    'refuses mutually consistent observations with the wrong %s',
    async (key) => {
      const f = fixture();
      for (const observation of f.observations)
        observation.input[key] = 'mutually-equal-but-untested';
      expect(f.comparison.versus[0]!.sameInput).toBe(true);
      await expect(f.port.verify(f.binding)).rejects.toThrow('observations');
    },
  );
  it.each(['foreign', 'experiment', 'arm', 'repetition'] as const)(
    'refuses coordinated membership and observation replacement from another %s',
    async (kind) => {
      const f = fixture();
      const runId =
        kind === 'foreign'
          ? 'foreign'
          : childRunId(
              kind === 'experiment' ? 'pr-other' : 'pr-one',
              kind === 'arm' ? 'candidate' : 'default',
              kind === 'repetition' ? 2 : 1,
            );
      f.stored.runs[0]!.runId = runId;
      f.observations[0]!.runId = runId;
      f.observations[0]!.summary.runId = runId;
      if (kind === 'arm' || kind === 'repetition') {
        const other = kind === 'arm' ? 1 : 2;
        const original = childRunId('pr-one', 'default', 1);
        f.stored.runs[other]!.runId = original;
        f.observations[other]!.runId = original;
        f.observations[other]!.summary.runId = original;
      }
      expect(new Set(f.stored.runs.map((member) => member.runId)).size).toBe(12);
      expect(f.comparison.versus[0]!.sameInput).toBe(true);
      expect(f.comparison.winner).toBe('candidate');
      await expect(f.port.verify(f.binding)).rejects.toThrow('observations');
    },
  );
  it.each(['runId', 'candidate', 'repetition', 'duplicate', 'missing-input'] as const)(
    'refuses substituted observation %s',
    async (field) => {
      const f = fixture();
      if (field === 'runId') f.observations[0]!.runId = 'foreign';
      if (field === 'candidate') f.observations[0]!.candidate = 'candidate';
      if (field === 'repetition') f.observations[0]!.repetition = 2;
      if (field === 'duplicate') f.observations[0] = f.observations[1]!;
      if (field === 'missing-input') f.observations[0]!.input = null as never;
      await expect(f.port.verify(f.binding)).rejects.toThrow('observations');
    },
  );
});
