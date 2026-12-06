import { describe, expect, it, vi } from 'vitest';

import { improvementProbeExperiments } from '../../src/app/improvements/automation/probe-experiments.ts';
import { improvementProbePlan } from '../../src/app/improvements/automation/probe-plan.ts';
import { buildCandidateSnapshots } from '../../src/feature/improvements/services/generation/snapshots.ts';
import { canonical } from '../../src/feature/improvements/types/canonical.ts';
import type { Candidate, ImprovementState } from '../../src/feature/improvements/types/index.ts';
import type { RunsServices } from '../../src/feature/runs/services/index.ts';
import {
  compareExperiment,
  type ProbeComparison,
  type ProbeExperiment,
  type ProbeObservation,
  type ProbeView,
  type RunState,
} from '../../src/feature/runs/types/index.ts';
import type { ProbeSummary } from '../../src/feature/runs/types/probe/harness-comparison.ts';
import { config, finish, group, run, step } from '../feature/runs/helpers.ts';

/** The two canonical snapshot configurations of the fixture candidate: one changed value. */
function snapshots() {
  const base = config();
  return buildCandidateSnapshots(canonical(base), canonical({ ...base, max: 6 }));
}

/** The states the plan port resolves the candidate's evidence against. */
class FakeStates {
  readonly states = new Map<string, RunState>();

  lookup(id: string): RunState | undefined {
    return this.states.get(id);
  }
}

/** The plan port reads only `states.lookup`; the rest of the runs service stays out of the test. */
function planPort(states: FakeStates, readAttachment?: Parameters<typeof improvementProbePlan>[2]) {
  return improvementProbePlan(
    { states } as unknown as Parameters<typeof improvementProbePlan>[0],
    undefined,
    readAttachment,
  );
}

function improvementState(): ImprovementState {
  return {
    id: 'one',
    repository: '/repo',
    pipeline: 'feature',
    rev: 1,
    policyRevision: 'policy',
    stage: 'candidate',
    entities: [],
    createdAt: 0,
    updatedAt: 0,
  };
}

function candidate(
  evidence: string[],
  sourceRootIds: string[],
  built: ReturnType<typeof snapshots> = snapshots(),
): Candidate {
  return {
    kind: 'candidate',
    id: 'one:candidate',
    improvementId: 'one',
    rev: 5,
    policyRevision: 'policy',
    repository: '/repo',
    pipeline: 'feature',
    hypothesisId: 'one:hypothesis',
    sourceVersions: { normalization: '1', harness: 'base-1' },
    sourceRootIds,
    ...built,
    ...(evidence.length > 0
      ? {
          provenance: {
            operation: { kind: 'additional_prompt' as const, text: 'Check assertions' },
            target: { pipeline: 'build', step: 'review', changeKind: 'additional_prompt' as const },
            baselineVersions: { harness: 'base-1' },
            evidence,
            expectedSignal: 'review_return:decrease',
            generator: {
              id: 'gen',
              model: 'fake',
              schemaVersion: 1,
              attempt: 1,
              policyRevision: 'policy',
            },
          },
        }
      : {}),
  };
}

/** One finished probe pair per repetition; every pair is complete and the improved check wins. */
function summary(runId: string, applied: boolean, over: Partial<ProbeSummary> = {}): ProbeSummary {
  return {
    runId,
    task: 'task 1',
    baseCommit: 'abc',
    actualDelivery: 'not_attempted',
    allGroupsMerged: applied,
    check: { applied, conflicts: 0, error: null },
    outsideChanges: 0,
    denials: 0,
    reviewerGroups: ['group-1'],
    reviewerAttempts: [{ group: 'group-1', round: 1, seq: 1, status: 'finished', verdict: 'done' }],
    cost: 1,
    wallMs: 100,
    attemptDurationMs: 100,
    inputTokens: 10,
    outputTokens: 20,
    ...over,
  };
}

function observation(
  candidateVariant: string,
  repetition: number,
  sum: ProbeSummary,
  over: Partial<ProbeObservation> = {},
): ProbeObservation {
  return {
    candidate: candidateVariant,
    repetition,
    runId: sum.runId,
    finished: true,
    groups: 1,
    merged: sum.allGroupsMerged === true ? 1 : 0,
    conflicts: 0,
    clean: sum.check.applied === true && sum.allGroupsMerged === true,
    denials: 0,
    outsideChanges: 0,
    verdicts: { done: 1, rejected: 0, needs_human: 0 },
    tokens: 30,
    error: null,
    input: { context: 'task 1@abc', config: 'pinned' },
    summary: sum,
    ...over,
  };
}

function experimentView(): ProbeExperiment {
  return {
    id: 'pr-x',
    repository: '/repo',
    sourceRun: 'run-a',
    sourceGroup: 'group-1',
    groupTitle: 'Group 1',
    split: false,
    pipeline: 'feature',
    task: 'task 1',
    baseCommit: 'abc',
    provider: null,
    skip: [],
    candidates: ['base', 'improved'],
    repetitions: 6,
    budget: { maxRuns: 12, maxTokens: null },
    planned: 12,
    stopped: null,
    stopReason: null,
    runs: [],
    createdAt: 0,
    proposalPath: null,
  };
}

function view(over: {
  status?: ProbeComparison['status'];
  sameInput?: boolean;
  observations?: ProbeObservation[];
  waiting?: string | null;
}): ProbeView {
  const observations =
    over.observations ??
    Array.from({ length: 6 }, (_, index) => [
      observation('base', index + 1, summary(`pb-${index + 1}`, false)),
      observation('improved', index + 1, summary(`pi-${index + 1}`, true)),
    ]).flat();
  if (over.sameInput === false) observations[0]!.input = { context: 'different', config: 'pinned' };
  if (over.status === 'running') observations.at(-1)!.finished = false;
  const experiment: ProbeExperiment = {
    ...experimentView(),
    repetitions: Math.max(...observations.map((entry) => entry.repetition)),
    planned: observations.length,
    runs: observations.map(({ runId, candidate, repetition }) => ({
      runId,
      candidate,
      repetition,
    })),
    ...(over.waiting === undefined ? {} : { waiting: over.waiting }),
    ...(over.status === 'budget_exhausted' ? { stopped: 'tokens' as const } : {}),
    ...(over.status === 'failed' ? { stopped: 'creation_failed' as const } : {}),
  };
  const comparison = compareExperiment(experiment, observations);
  return {
    experiment,
    status: comparison.status,
    comparison,
    proposalPath: null,
    warnings: [],
  };
}

function runsShowing(view: ProbeView | null): RunsServices {
  return {
    probes: {
      find: () => view?.experiment ?? null,
      show: async () => {
        if (view === null) throw new Error('unknown experiment');
        return view;
      },
    },
  } as unknown as RunsServices;
}

describe('the automatic probe plan port', () => {
  it('pins the source run of the evidence, its task and both verified snapshots', async () => {
    const states = new FakeStates();
    states.states.set('run-a', run(2, { id: 'run-a' }));
    const port = planPort(states);
    const plan = await port.prepare({
      state: improvementState(),
      candidate: candidate(
        [
          'runs/run-a/groups/group-1/attempts/1/rejected',
          'runs/run-a/groups/group-2/attempts/2/rejected',
        ],
        ['run-a'],
      ),
      repetitions: 6,
    });
    expect(plan).toMatchObject({
      rootRunId: 'run-a',
      sourceGroup: 'group-1',
      task: 'task 1',
      baseCommit: 'abc',
      repetitions: 6,
      baseline: { variant: 'baseline' },
      candidate: { variant: 'improved' },
    });
    const pinned = plan as Exclude<typeof plan, { reason: string }>;
    const rebuilt = candidate([], ['run-a']);
    expect(pinned.baseline.config).toBe(rebuilt.baseSnapshot);
    expect(pinned.baseline.digest).toBe(rebuilt.baseDigest);
    expect(pinned.candidate.config).toBe(rebuilt.resultSnapshot);
    expect(pinned.candidate.digest).toBe(rebuilt.resultDigest);
  });

  it('pins the exact evidence group, skip and attachments, even when the variant is improved', async () => {
    const states = new FakeStates();
    const source = run(2, { id: 'run-a' });
    source.run.variant = 'improved';
    source.run.skippedSteps = ['review'];
    source.run.attachments = [
      { id: 'attachment', fileName: 'task.md', mediaType: 'text/markdown', size: 5 },
    ];
    states.states.set('run-a', source);
    const prepared = await planPort(states, async () => Buffer.from('bytes')).prepare({
      state: improvementState(),
      candidate: candidate(['runs/run-a/groups/group-2/attempts/1/rejected'], ['run-a']),
      repetitions: 6,
    });
    expect(prepared).toMatchObject({
      sourceGroup: 'group-2',
      task: 'task 2',
      baseline: { variant: 'baseline' },
      candidate: { variant: 'improved' },
      input: { skip: ['review'], attachments: source.run.attachments },
    });
    source.run.attachments[0]!.fileName = 'changed';
    expect(
      (prepared as { input: { attachments: { fileName: string }[] } }).input.attachments[0]!
        .fileName,
    ).toBe('task.md');
    const gone = await planPort(states).prepare({
      state: improvementState(),
      candidate: candidate(['runs/run-a/groups/missing/attempts/1/rejected'], ['run-a']),
      repetitions: 6,
    });
    expect(gone).toEqual({ reason: 'candidate_group_gone:run-a/missing' });
  });

  it('resolves evidence through the probe chain to its root and accepts a bare run id', async () => {
    const states = new FakeStates();
    states.states.set('run-a', run(2, { id: 'run-a' }));
    states.states.set('probe-9', run(1, { id: 'probe-9', probeOf: 'run-a' }));
    const port = planPort(states);
    const throughChain = await port.prepare({
      state: improvementState(),
      candidate: candidate(['runs/probe-9/groups/group-1/attempts/1/rejected'], ['probe-9']),
      repetitions: 6,
    });
    expect(throughChain).toMatchObject({ rootRunId: 'run-a' });
    const bareId = await port.prepare({
      state: improvementState(),
      candidate: candidate([], ['run-a']),
      repetitions: 6,
    });
    expect(bareId).toMatchObject({ rootRunId: 'run-a' });
  });

  it('refuses a tampered snapshot with a reason instead of a substitute input', async () => {
    const states = new FakeStates();
    states.states.set('run-a', run(2, { id: 'run-a' }));
    const port = planPort(states);
    const tampered = candidate([], ['run-a']);
    const tamper = {
      ...tampered,
      resultDigest: `0${tampered.resultDigest.slice(0, -1)}`,
    } as Candidate;
    const refused = await port.prepare({
      state: improvementState(),
      candidate: tamper,
      repetitions: 6,
    });
    expect(refused).toEqual({
      reason: 'candidate_snapshots_invalid:Candidate snapshot digest mismatch',
    });
  });

  it('names the lost root of the evidence instead of guessing a source', async () => {
    const port = planPort(new FakeStates());
    const lost = await port.prepare({
      state: improvementState(),
      candidate: candidate(['runs/ghost/groups/group-1/attempts/1/rejected'], ['ghost']),
      repetitions: 6,
    });
    expect(lost).toEqual({
      reason: 'candidate_root_gone:runs/ghost/groups/group-1/attempts/1/rejected',
    });
    const empty = await port.prepare({
      state: improvementState(),
      candidate: candidate([], []),
      repetitions: 6,
    });
    expect(empty).toEqual({ reason: 'candidate_evidence_missing' });
  });

  it('never substitutes an available sourceRootId for explicitly named evidence that vanished', async () => {
    const states = new FakeStates();
    states.states.set('available', run(1, { id: 'available' }));
    const result = await planPort(states).prepare({
      state: improvementState(),
      candidate: candidate(['runs/missing/groups/group-1/attempts/1/rejected'], ['available']),
      repetitions: 6,
    });
    expect(result).toEqual({
      reason: 'candidate_root_gone:runs/missing/groups/group-1/attempts/1/rejected',
    });
  });

  it('revalidates attachment bytes of a persisted plan before admission, not just metadata', async () => {
    const states = new FakeStates();
    const source = run(1, { id: 'run-a' });
    source.run.attachments = [{ id: 'a1', fileName: 'task.md', size: 4, mediaType: 'text/plain' }];
    states.states.set('run-a', source);
    let bytes = Buffer.from('same');
    const port = planPort(states, async () => bytes);
    const current = candidate(['runs/run-a/groups/group-1/attempts/1/rejected'], ['run-a']);
    const state = improvementState();
    const plan = await port.prepare({ state, candidate: current, repetitions: 6 });
    if ('reason' in plan) throw new Error(plan.reason);
    expect(await port.verify!({ state, candidate: current, plan })).toBeNull();
    bytes = Buffer.from('evil');
    expect(await port.verify!({ state, candidate: current, plan })).toEqual({
      reason: 'candidate_probe_input_changed',
    });
    const unavailable = await planPort(states).prepare({
      state,
      candidate: current,
      repetitions: 6,
    });
    expect(unavailable).toEqual({ reason: 'candidate_attachments_unverified' });
  });

  it('rejects a changed generation skill manifest before preparing or reserving the plan', async () => {
    const states = new FakeStates();
    states.states.set('run-a', run(1, { id: 'run-a' }));
    const current = candidate(['runs/run-a/groups/group-1/attempts/1/rejected'], ['run-a']);
    current.sourceVersions['skills:manifest'] = 'original';
    let manifest = 'original';
    const port = improvementProbePlan(
      { states } as unknown as Parameters<typeof improvementProbePlan>[0],
      () => ({ sourceVersions: { 'skills:manifest': manifest }, skills: [] }) as never,
    );
    const state = improvementState();
    const plan = await port.prepare({ state, candidate: current, repetitions: 6 });
    if ('reason' in plan) throw new Error(plan.reason);
    manifest = 'changed-content-or-resolution';
    expect(await port.verify!({ state, candidate: current, plan })).toEqual({
      reason: 'candidate_skills_changed',
    });
  });

  it('refuses a source run outside the repository or the pipeline of the improvement', async () => {
    const states = new FakeStates();
    const foreign = run(2, { id: 'run-a' });
    foreign.run.repository = '/other';
    states.states.set('run-a', foreign);
    const port = planPort(states);
    const foreignRepository = await port.prepare({
      state: improvementState(),
      candidate: candidate([], ['run-a']),
      repetitions: 6,
    });
    expect(foreignRepository).toEqual({ reason: 'candidate_scope_mismatch' });
    states.states.set('run-b', run(2, { id: 'run-b' }));
    const foreignPipeline = await port.prepare({
      state: { ...improvementState(), pipeline: 'other' },
      candidate: candidate([], ['run-b']),
      repetitions: 6,
    });
    expect(foreignPipeline).toEqual({ reason: 'candidate_scope_mismatch' });
  });

  it('probes the split step of a split source, else the first task', async () => {
    const states = new FakeStates();
    const splitSource = run(1, { id: 'run-a' });
    splitSource.split = {
      ...group(splitSource, 'group-1'),
      slug: '_split',
      title: 'split',
      position: -1,
    };
    states.states.set('run-a', splitSource);
    const port = planPort(states);
    const split = await port.prepare({
      state: improvementState(),
      candidate: candidate([], ['run-a']),
      repetitions: 6,
    });
    expect(split).toMatchObject({ sourceGroup: '_split', task: 'task 1' });
    states.states.set('run-b', run(2, { id: 'run-b' }));
    const first = await port.prepare({
      state: improvementState(),
      candidate: candidate([], ['run-b']),
      repetitions: 6,
    });
    expect(first).toMatchObject({ sourceGroup: 'group-1', task: 'task 1' });
  });

  it('refuses an unprobeable source and a snapshot without the improvement pipeline', async () => {
    const states = new FakeStates();
    const empty = run(1, { id: 'run-a' });
    empty.groups = [];
    states.states.set('run-a', empty);
    const port = planPort(states);
    const unprobeable = await port.prepare({
      state: improvementState(),
      candidate: candidate([], ['run-a']),
      repetitions: 6,
    });
    expect(unprobeable).toEqual({ reason: 'candidate_root_unprobeable:run-a' });
    states.states.set('run-b', run(1, { id: 'run-b' }));
    const bare = buildCandidateSnapshots(
      canonical({ pipelines: [] }),
      canonical({ pipelines: [], x: 1 }),
    );
    const elsewhere = await port.prepare({
      state: improvementState(),
      candidate: candidate([], ['run-b'], bare),
      repetitions: 6,
    });
    expect(elsewhere).toEqual({ reason: 'pipeline_missing' });
    const resultWithout = buildCandidateSnapshots(
      canonical(config()),
      canonical({ pipelines: [] }),
    );
    const lostCandidate = await port.prepare({
      state: improvementState(),
      candidate: candidate([], ['run-b'], resultWithout),
      repetitions: 6,
    });
    expect(lostCandidate).toEqual({ reason: 'candidate_pipeline_missing' });
  });
});

describe('the automatic probe experiments port', () => {
  it('starts the admitted plan under its own id with the pinned configurations', async () => {
    const startAdmitted = vi.fn(async () => ({ runIds: [] }));
    const serial = vi.fn(<T>(work: () => Promise<T>): Promise<T> => work());
    const runs = { engine: { serial }, probes: { startAdmitted } } as unknown as RunsServices;
    const port = improvementProbeExperiments(runs);
    const built = snapshots();
    await port.start({
      id: 'pr-x',
      repository: '/repo',
      pipeline: 'feature',
      fingerprint: 'fp-1',
      plan: {
        rootRunId: 'run-a',
        sourceGroup: 'group-1',
        task: 'task 1',
        baseCommit: 'abc',
        repetitions: 6,
        baseline: { variant: 'base', config: built.baseSnapshot, digest: built.baseDigest },
        candidate: {
          variant: 'improved',
          config: built.resultSnapshot,
          digest: built.resultDigest,
        },
      },
    });
    expect(startAdmitted).toHaveBeenCalledWith({
      id: 'pr-x',
      plan: {
        sourceRun: 'run-a',
        sourceGroup: 'group-1',
        task: 'task 1',
        baseCommit: 'abc',
        repetitions: 6,
        candidates: [
          { variant: 'base', config: JSON.parse(built.baseSnapshot) },
          { variant: 'improved', config: JSON.parse(built.resultSnapshot) },
        ],
      },
      fingerprint: 'fp-1',
    });
  });

  it('reads the existing comparison as the only judge: every safe pair won is positive', async () => {
    const port = improvementProbeExperiments(runsShowing(view({})));
    const outcome = await port.result('pr-x');
    expect(outcome).toMatchObject({
      status: 'ready',
      finished: true,
      comparisonRef: 'probe-comparison:pr-x',
      outcome: 'positive',
      winner: 'improved',
      spent: { runs: 12, tokens: 360, unknownTokens: false },
    });
    expect(outcome!.runIds).toHaveLength(12);
  });

  it('does not turn five safe wins and an unknown sixth check into a recommendation', async () => {
    const compared = view({});
    const unknown = compared.comparison.observations.at(-1)!;
    unknown.clean = false;
    unknown.summary = summary(unknown.runId, true, {
      check: { applied: null, conflicts: null, error: null },
    });
    compared.comparison = compareExperiment(compared.experiment, compared.comparison.observations);
    expect(compared.comparison.versus[0]).toMatchObject({ wins: 5, significant: false });
    expect(compared.comparison.winner).toBeNull();
    const outcome = await improvementProbeExperiments(runsShowing(compared)).result('pr-x');
    expect(outcome).toMatchObject({ finished: true, outcome: 'insufficient', winner: null });
  });

  it('concludes a check tie or a draw without a proposal', async () => {
    const tied = await improvementProbeExperiments(
      runsShowing(
        view({
          observations: [
            observation('base', 1, summary('pb-1', true)),
            observation('improved', 1, summary('pi-1', true)),
            observation('base', 2, summary('pb-2', true)),
            observation('improved', 2, summary('pi-2', true)),
          ],
        }),
      ),
    ).result('pr-x');
    expect(tied).toMatchObject({ finished: true, outcome: 'insufficient' });
    expect(tied).toMatchObject({ winner: null });
  });

  it('marks a broken check, outside changes, or different repeated input unsafe', async () => {
    const brokenCheck = await improvementProbeExperiments(
      runsShowing(
        view({
          observations: [
            observation('base', 1, summary('pb-1', false)),
            observation(
              'improved',
              1,
              summary('pi-1', true, {
                check: { applied: null, conflicts: null, error: 'the check did not run' },
                allGroupsMerged: null,
              }),
              { error: 'the check did not run' },
            ),
            observation('base', 2, summary('pb-2', false)),
            observation('improved', 2, summary('pi-2', true)),
          ],
        }),
      ),
    ).result('pr-x');
    expect(brokenCheck).toMatchObject({ outcome: 'unsafe' });
    const outside = await improvementProbeExperiments(
      runsShowing(
        view({
          observations: [
            observation('base', 1, summary('pb-1', false)),
            observation('improved', 1, summary('pi-1', true, { outsideChanges: 1 }), {
              outsideChanges: 1,
            }),
            observation('base', 2, summary('pb-2', false)),
            observation('improved', 2, summary('pi-2', true)),
          ],
        }),
      ),
    ).result('pr-x');
    expect(outside).toMatchObject({ outcome: 'unsafe' });
    const differentInput = await improvementProbeExperiments(
      runsShowing(view({ sameInput: false })),
    ).result('pr-x');
    expect(differentInput).toMatchObject({ outcome: 'unsafe' });
  });

  it('marks an exhausted or failed comparison unsafe and a running one unfinished', async () => {
    const unfinished = observation('improved', 2, summary('pi-2', true), { finished: false });
    const exhausted = await improvementProbeExperiments(
      runsShowing(
        view({
          status: 'budget_exhausted',
          observations: [
            observation('base', 1, summary('pb-1', false)),
            observation('improved', 1, summary('pi-1', true)),
            observation('base', 2, summary('pb-2', false)),
            unfinished,
          ],
        }),
      ),
    ).result('pr-x');
    expect(exhausted).toMatchObject({ status: 'budget_exhausted', outcome: 'unsafe' });
    const failed = await improvementProbeExperiments(
      runsShowing(
        view({
          status: 'failed',
          observations: [
            observation('base', 1, summary('pb-1', false)),
            observation('improved', 1, summary('pi-1', true)),
            observation('base', 2, summary('pb-2', false)),
            unfinished,
          ],
        }),
      ),
    ).result('pr-x');
    expect(failed).toMatchObject({ status: 'failed', outcome: 'unsafe' });
    const running = await improvementProbeExperiments(
      runsShowing(view({ status: 'running' })),
    ).result('pr-x');
    expect(running).toMatchObject({ status: 'running', finished: false, outcome: 'insufficient' });
  });

  it('does not conclude between batches before the executor creates the next pair', async () => {
    const partial = view({});
    partial.experiment.runs = partial.experiment.runs.slice(0, 10);
    const port = improvementProbeExperiments(runsShowing(partial));
    expect(await port.result('pr-x')).toMatchObject({ finished: false });
    partial.experiment.runs.push(
      { runId: 'next-base', candidate: 'base', repetition: 6 },
      { runId: 'next-improved', candidate: 'improved', repetition: 6 },
    );
    expect(await port.result('pr-x')).toMatchObject({ finished: true });
  });

  it('does not conclude a held plan: a wait is not a finished comparison', async () => {
    const port = improvementProbeExperiments(
      runsShowing(view({ waiting: 'the task queue is stopped' })),
    );
    // An admitted plan behind a stopped queue: no run exists yet, the comparison is empty.
    const empty = await port.result('pr-x');
    expect(empty).toMatchObject({ status: 'ready', finished: false });
    // A settled repetition while the next one waits: still no conclusion.
    const settledButWaiting = await improvementProbeExperiments(
      runsShowing(
        view({
          waiting: 'the task queue is stopped',
          observations: [
            observation('base', 1, summary('pb-1', false)),
            observation('improved', 1, summary('pi-1', true)),
          ],
        }),
      ),
    ).result('pr-x');
    expect(settledButWaiting).toMatchObject({ status: 'ready', finished: false });
    // Without the hold the same comparison decides as usual.
    const cleared = await improvementProbeExperiments(runsShowing(view({}))).result('pr-x');
    expect(cleared).toMatchObject({ status: 'ready', finished: true });
  });

  it('flags unknown token measurements of finished probes and unknown experiments', async () => {
    const unknownTokens = await improvementProbeExperiments(
      runsShowing(
        view({
          observations: [
            observation('base', 1, summary('pb-1', false)),
            observation('improved', 1, summary('pi-1', true, { inputTokens: null })),
            observation('base', 2, summary('pb-2', false)),
            observation('improved', 2, summary('pi-2', true)),
          ],
        }),
      ),
    ).result('pr-x');
    expect(unknownTokens).toMatchObject({
      outcome: 'insufficient',
      spent: { unknownTokens: true },
    });
    const gone = await improvementProbeExperiments(runsShowing(null)).result('pr-ghost');
    expect(gone).toBeNull();
  });

  it('stops the experiment: halts it and cancels only the runs still active', async () => {
    const halt = vi.fn(async () => undefined);
    const event = vi.fn(async () => undefined);
    const finished = run(1, { id: 'r2' });
    step(finished);
    finish(finished, 'done');
    group(finished).status = 'merged';
    finished.run.finishedAt = 1;
    const runs = {
      engine: { serial: async <T>(work: () => Promise<T>) => work() },
      probes: {
        find: () =>
          ({
            id: 'pr-x',
            runs: [
              { runId: 'r1', candidate: 'base', repetition: 1 },
              { runId: 'r2', candidate: 'improved', repetition: 1 },
            ],
          }) as ProbeExperiment,
        halt,
      },
      requests: { event },
      states: { lookup: (id: string) => (id === 'r1' ? run(1, { id: 'r1' }) : finished) },
    } as unknown as RunsServices;
    const stopped = await improvementProbeExperiments(runs).stop('pr-x');
    expect(halt).toHaveBeenCalledWith('pr-x', 'the improvement was cancelled');
    expect(event).toHaveBeenCalledTimes(1);
    expect(event).toHaveBeenCalledWith('r1', { kind: 'cancel', group: null });
    expect(stopped).toEqual(['r1']);
    const unknown = await improvementProbeExperiments({
      probes: { find: () => null, halt },
    } as unknown as RunsServices).stop('pr-ghost');
    expect(unknown).toEqual([]);
    expect(halt).toHaveBeenCalledTimes(1);
  });

  it('collects members only after halt serialized behind a currently creating batch', async () => {
    const experiment = experimentView();
    experiment.runs = [{ runId: 'already-created', candidate: 'base', repetition: 1 }];
    experiment.pendingRuns = [
      { runId: 'created-but-response-lost', candidate: 'base', repetition: 2 },
    ];
    const halt = vi.fn(async () => {
      // A batch ahead of halt creates its other member before halt sets the durable stop.
      experiment.runs.push({ runId: 'created-before-halt', candidate: 'improved', repetition: 1 });
      experiment.stopped = 'cancelled';
    });
    const event = vi.fn(async () => undefined);
    const serial = vi.fn(async <T>(work: () => Promise<T>) => {
      expect(experiment.stopped).toBe('cancelled');
      return work();
    });
    const runs = {
      engine: { serial },
      probes: { find: () => structuredClone(experiment), halt },
      states: { lookup: (id: string) => run(1, { id }) },
      requests: { event },
    } as unknown as RunsServices;
    const stopped = await improvementProbeExperiments(runs).stop('pr-x');
    expect(stopped).toEqual([
      'already-created',
      'created-before-halt',
      'created-but-response-lost',
    ]);
    expect(event).toHaveBeenCalledTimes(3);
    expect(serial).toHaveBeenCalledOnce();
  });

  it('keeps cancellation retryable after a transient failure for a still-running exact member', async () => {
    const experiment = experimentView();
    experiment.runs = [{ runId: 'active', candidate: 'base', repetition: 1 }];
    const event = vi.fn(async () => {
      throw new Error('temporary failure');
    });
    const runs = {
      engine: { serial: async <T>(work: () => Promise<T>) => work() },
      probes: { find: () => experiment, halt: vi.fn(async () => undefined) },
      states: { lookup: () => run(1, { id: 'active' }) },
      requests: { event },
    } as unknown as RunsServices;
    await expect(improvementProbeExperiments(runs).stop('pr-x')).rejects.toThrow(
      'temporary failure',
    );
  });
});
