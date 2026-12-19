import { describe, expect, it } from 'vitest';

import { transition } from '../../../src/feature/runs/machine/index.ts';
import {
  captureManagedImplementation,
  createRun,
  type NewRun,
  type RunState,
  describeFailReason,
  restoreManagedImplementation,
  stepsOf,
} from '../../../src/feature/runs/types/index.ts';
import {
  applyVariant,
  findPipeline,
  type RuntimeChain,
} from '../../../src/feature/swarm-config/types/index.ts';

import { managedTemplate } from '../../fixtures/managed-template.ts';
import { config, finish, group, run, step } from './helpers.ts';
import { atFinal, input, revision, verification } from './unit-plan.helpers.ts';

const TEXT = `swarm:
  max: 5
  chains:
    fallback:
      name: Fallback
      mode: on_error
      runtimes:
        - { runtime: opencode, model: openai/gpt-5 }
        - { runtime: claude, model: sonnet }
  specialists:
    plan: { name: Plan }
    coder: { name: Coder, runtime: claude, model: sonnet }
    deep: { name: Deep, runtime: claude, model: opus }
    reviewer: { name: Reviewer, permissions: read }
    qa: { name: QA }
  pipelines:
    feature:
      steps:
        - { id: plan, specialist: plan }
        - { id: code, specialist: coder }
        - { id: review, specialist: reviewer, on_reject: { goto: code, max_rounds: 3 } }
        - { id: qa, specialist: qa }
      variants:
        light:
          skip: [review]
        strong:
          steps:
            code: { model: opus, additional_prompt: "Be thorough" }
        resilient:
          steps:
            code: { runtime_chain: fallback }
        deep:
          steps:
            code: { specialist: deep }
    explore:
      steps:
        - { id: look, specialist: plan }
        - { id: check, specialist: reviewer }
    epic:
      split: { specialist: coder, pipeline: explore }
      variants:
        strong: { split: { model: opus } }
`;

/** The event the daemon builds: the current configuration with the variant applied. */
function switchTo(state: RunState, variant: string, text = TEXT) {
  return transition(
    state,
    {
      kind: 'variant_set',
      variant,
      config: applyVariant(config(text), state.run.pipeline, variant),
    },
    3000,
  );
}

function codeStep(state: RunState) {
  return stepsOf(state.run, group(state)).find((candidate) => candidate.id === 'code')!;
}

/** A run that starts at the code step: the first attempt is running. */
function runningCode(variant = 'default'): RunState {
  const state = run(1, { configText: TEXT, variant, skip: ['plan'] });
  step(state);
  return state;
}

function managedRequest(): NewRun {
  const request = input({ unitPlan: undefined, implementationContinuation: undefined });
  request.config.pipelines[0]!.steps.find((item) => item.id === 'code')!.managedImplementation = {
    ...managedTemplate,
    v: 1,
    mode: 'units',
  };
  return request;
}

function managedRun(request: NewRun): RunState {
  const { config } = request;
  const frozen = captureManagedImplementation(request, config, config, 'default')!;
  const restored = restoreManagedImplementation(request, config, frozen, 'default');
  return createRun({ ...request, ...restored.policy, config: restored.config });
}

function addTestProviders(request: NewRun): void {
  request.config.providers.push(
    { slug: 'saved', name: 'Saved', enabled: true, access: [], models: {}, level: 'project' },
    { slug: 'other', name: 'Other', enabled: true, access: [], models: {}, level: 'project' },
  );
}

function plannerVariant(request: NewRun, planner = 'plan') {
  const next = structuredClone(request.config);
  const original = next.specialists.find((item) => item.slug === 'plan')!;
  const replacement = { ...original, slug: 'replacement-planner', permissions: 'edit' as const };
  next.specialists.push(replacement);
  next.pipelines[0]!.variants = [
    {
      id: 'new-runs-off',
      name: null,
      skip: [],
      split: null,
      steps: {
        code: { managedImplementation: false },
        [planner]: { specialist: replacement.slug, additionalPrompt: 'Re-check assumptions' },
      },
    },
  ];
  return applyVariant(next, request.pipeline, 'new-runs-off');
}

describe('switching the variant of a run', () => {
  it('writes the overrides of the new variant into the snapshot', () => {
    const state = runningCode();
    switchTo(state, 'strong');
    expect(state.run.variant).toBe('strong');
    expect(codeStep(state)).toMatchObject({
      specialist: 'coder',
      additionalPrompt: 'Be thorough',
      agent: { model: 'opus' },
    });
  });

  it('removes the overrides when the run goes back to default', () => {
    const state = run(1, { configText: TEXT, variant: 'strong', skip: ['plan'] });
    switchTo(state, 'default');
    expect(state.run.variant).toBe('default');
    expect(codeStep(state).agent).toBeUndefined();
    expect(codeStep(state).additionalPrompt).toBeNull();
  });

  it('keeps the steps, the skips and the passed steps', () => {
    const state = runningCode();
    const before = stepsOf(state.run, group(state)).map((candidate) => candidate.id);
    const skipped = [...state.run.skippedSteps];
    switchTo(state, 'light');
    expect(stepsOf(state.run, group(state)).map((candidate) => candidate.id)).toEqual(before);
    expect(state.run.skippedSteps).toEqual(skipped);
  });

  it('stops the running step whose executor changed and starts it again', () => {
    const state = runningCode();
    const first = group(state).attempts[0]!;
    first.sessionId = 'session-1';
    const effects = switchTo(state, 'strong');
    expect(effects).toEqual([
      { kind: 'stop_attempt', run: 'run000000001', group: 'group-1', seq: first.seq },
    ]);
    expect(first).toMatchObject({
      status: 'cancelled',
      reason: { kind: 'variant', from: 'default', to: 'strong' },
    });
    expect(group(state)).toMatchObject({
      status: 'queued',
      pending: { stepIndex: first.stepIndex, resume: false },
    });
    step(state, 3500);
    const second = group(state).attempts[1]!;
    expect(second).toMatchObject({ stepId: 'code', model: 'opus', status: 'running' });
    expect(second.resumeSession).toBeNull();
  });

  it('keeps the feedback and the answer for the new attempt', () => {
    const state = runningCode();
    const first = group(state).attempts[0]!;
    first.input = { ...first.input, feedback: 'fix the tests', humanAnswer: 'use sqlite' };
    switchTo(state, 'strong');
    expect(group(state).pending).toMatchObject({
      feedback: 'fix the tests',
      humanAnswer: 'use sqlite',
      resume: false,
    });
  });

  it('restarts the step with another specialist', () => {
    const state = runningCode();
    switchTo(state, 'deep');
    step(state, 3500);
    expect(group(state).attempts[1]).toMatchObject({ specialist: 'deep', model: 'opus' });
  });

  it('starts the first attempt of the chain of the new variant with its first item', () => {
    const state = runningCode();
    switchTo(state, 'resilient');
    step(state, 3500);
    expect(group(state).attempts[1]).toMatchObject({ runtime: 'opencode', model: 'openai/gpt-5' });
  });

  it('leaves the running step alone when its definition did not change', () => {
    const state = run(1, { configText: TEXT });
    step(state);
    const running = group(state).attempts[0]!;
    expect(running.stepId).toBe('plan');
    const effects = switchTo(state, 'strong');
    expect(effects).toEqual([]);
    expect(running.status).toBe('running');
    expect(state.run.variant).toBe('strong');
  });

  it('does not apply the skips of the new variant', () => {
    const state = run(1, { configText: TEXT });
    switchTo(state, 'light');
    expect(stepsOf(state.run, group(state)).map((candidate) => candidate.id)).toContain('review');
    expect(state.run.skippedSteps).toEqual([]);
  });

  it('does not resume the session of a group that waits on a changed step', () => {
    const state = run(1, { configText: TEXT, skip: ['plan'] });
    const waiting = group(state);
    waiting.status = 'needs_human';
    waiting.question = 'Which database?';
    waiting.pending = { stepIndex: 0, feedback: null, humanAnswer: null, resume: true };
    expect(switchTo(state, 'strong')).toEqual([]);
    expect(waiting).toMatchObject({
      status: 'needs_human',
      question: 'Which database?',
      pending: { stepIndex: 0, resume: false },
    });
  });

  it('keeps the resumption of a group that waits on an unchanged step', () => {
    const state = run(1, { configText: TEXT });
    const waiting = group(state);
    waiting.status = 'needs_human';
    waiting.pending = { stepIndex: 0, feedback: null, humanAnswer: null, resume: true };
    switchTo(state, 'strong');
    expect(waiting.pending?.resume).toBe(true);
  });

  it('adds a specialist of the variant the snapshot did not have', () => {
    const state = runningCode();
    state.run.config.specialists = state.run.config.specialists.filter(
      (specialist) => specialist.slug !== 'deep',
    );
    switchTo(state, 'deep');
    expect(state.run.config.specialists.some((specialist) => specialist.slug === 'deep')).toBe(
      true,
    );
  });

  it('does nothing when the run already follows the variant', () => {
    const state = runningCode('strong');
    const before = JSON.stringify(state);
    expect(switchTo(state, 'strong')).toEqual([]);
    expect(JSON.stringify(state)).toBe(before);
  });
});

describe('switching the variant of a run with a split', () => {
  it('restarts the running split step and changes the split of the snapshot', () => {
    const state = run(1, { configText: TEXT, pipeline: 'epic', split: true });
    step(state);
    const splitGroup = state.split!;
    const running = splitGroup.attempts[0]!;
    const effects = switchTo(state, 'strong');
    expect(effects).toEqual([
      { kind: 'stop_attempt', run: 'run000000001', group: splitGroup.slug, seq: running.seq },
    ]);
    expect(running.reason).toEqual({ kind: 'variant', from: 'default', to: 'strong' });
    expect(findPipeline(state.run.config, 'epic')?.split?.agent).toEqual({ model: 'opus' });
    step(state, 3500);
    expect(splitGroup.attempts[1]).toMatchObject({ model: 'opus', status: 'running' });
  });
});

describe('a refused switch', () => {
  it.each(['pending', 'running'] as const)(
    'P9-53: selected plan recovery %s must be issuable before replacement',
    (status) => {
      const { state, group: work, attempt } = atFinal();
      const writer = state.run.config.pipelines[0]!.steps.find((item) => item.id === 'code')!;
      writer.humanReview = true;
      transition(
        state,
        {
          kind: 'unit_final_finished',
          group: work.slug,
          seq: attempt.seq,
          receiptIds: ['fresh-receipt'],
          elapsedMs: 80,
        },
        3000,
        verification(state),
      );
      expect(work.status).toBe('needs_human');
      transition(
        state,
        { kind: 'answer', group: work.slug, answer: 'request changes: Replan parser' },
        3100,
      );
      expect(work.pending).toMatchObject({ recoveryFor: 'review' });
      if (status === 'running') {
        step(state, 3200);
        expect(work.attempts.at(-1)?.input.review?.role).toBe('recovery');
      }
      const before = structuredClone(state);
      const next = structuredClone(state.run.config);
      const planner = next.pipelines[0]!.steps.find((item) => item.id === 'plan')!;
      planner.agent = { runtime: 'claude', model: 'sonnet' };
      const event = { kind: 'variant_set' as const, variant: 'replacement', config: next };
      expect(() => transition(state, event, 3300, undefined, new Set(['claude']))).toThrow(
        /assigned recovery requires a compatible runtime route/,
      );
      expect(state).toEqual(before);
      const effects = transition(state, event, 3400, undefined, new Set());
      expect(effects.filter((effect) => effect.kind === 'stop_attempt')).toHaveLength(
        status === 'running' ? 1 : 0,
      );
      // Simulate both exit barriers being known before the next issuance.
      if (status === 'running') {
        transition(
          state,
          {
            kind: 'attempt_exited',
            group: work.slug,
            seq: work.attempts.at(-1)!.seq,
            exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
          },
          3500,
        );
      }
      step(state, 3600);
      const replacement = work.attempts.at(-1)!;
      expect(replacement).toMatchObject({
        status: 'running',
        runtime: 'claude',
        input: { review: { role: 'recovery' } },
      });
      const plan = { ...revision(state), revision: 'p2', parentRevision: 'p1' };
      transition(
        state,
        {
          kind: 'report',
          group: work.slug,
          seq: replacement.seq,
          report: {
            verdict: 'done',
            summary: 'Refined plan',
            feedback: null,
            plan,
            strategy: {
              summary: 'Replan parser',
              slices: [{ title: 'Revise parser', acceptance: 'Parser regressions pass' }],
            },
          },
        },
        3700,
      );
      expect(replacement.report?.plan).toEqual(plan);
      const edge = { group: work.slug, seq: replacement.seq };
      transition(
        state,
        {
          ...edge,
          kind: 'attempt_exited',
          exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
        },
        3800,
      );
      transition(state, { ...edge, kind: 'commit_succeeded' }, 3900);
      expect(work.unitPlan?.revision).toEqual(plan);
    },
  );

  it.each(['issued', 'submitted', 'installed'] as const)(
    'P9-53: %s plan route does not require a fresh planner admission',
    (stage) => {
      const state = createRun(input());
      const work = state.groups[0]!;
      step(state, 1100);
      const planner = work.attempts.at(-1)!;
      const plan = revision(state);
      const report = {
        kind: 'report' as const,
        group: work.slug,
        seq: planner.seq,
        report: { verdict: 'done' as const, summary: 'First plan', feedback: null, plan },
      };
      if (stage !== 'issued') transition(state, report, 1200);
      if (stage === 'installed') {
        transition(
          state,
          {
            kind: 'attempt_exited',
            group: work.slug,
            seq: planner.seq,
            exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
          },
          1300,
        );
        expect(work.unitPlan?.revision).toEqual(plan);
      }
      const next = structuredClone(state.run.config);
      if (stage === 'installed')
        next.pipelines[0]!.steps[0]!.agent = { runtime: 'claude', model: 'sonnet' };
      expect(
        transition(
          state,
          { kind: 'variant_set', variant: 'change', config: next },
          1400,
          undefined,
          new Set([planner.runtime, 'claude']),
        ),
      ).toEqual([]);
      expect(work.attempts).toEqual([planner]);
      if (stage === 'issued') transition(state, report, 1500);
      expect(planner.report?.plan).toEqual(plan);
    },
  );

  it('P9-09: rejects losing the only planner, but allows a read-only replacement with new runs off', () => {
    const request = managedRequest();
    const state = managedRun(request);
    step(state);
    const work = state.groups[0]!;
    const running = work.attempts[0]!;
    expect(running).toMatchObject({ stepId: 'plan', status: 'running' });
    expect(work.unitPlan).toBeUndefined();
    const before = structuredClone(state);
    const next = plannerVariant(request);
    const change = () =>
      transition(state, { kind: 'variant_set', variant: 'new-runs-off', config: next }, 3000);

    expect(change).toThrow('managed_implementation: requires a preceding read-only planner');
    expect(state).toEqual(before);

    next.specialists.find((item) => item.slug === 'replacement-planner')!.permissions = 'read';
    expect(change()).toEqual([
      { kind: 'stop_attempt', run: state.run.id, group: work.slug, seq: running.seq },
    ]);
    expect(state.run.variant).toBe('new-runs-off');
    expect(state.run.unitPlan).toEqual(before.run.unitPlan);
    expect(state.run.implementationContinuation).toEqual(before.run.implementationContinuation);
    expect(state.run.verificationPolicy).toEqual(before.run.verificationPolicy);
    const steps = stepsOf(state.run, work);
    expect(steps.find((item) => item.id === 'code')?.managedImplementation).toEqual(
      managedTemplate,
    );
    expect(steps.find((item) => item.id === 'plan')?.additionalPrompt).toContain(
      managedTemplate.criteria[0],
    );
    step(state, 3500);
    const planner = work.attempts[1]!;
    expect(planner).toMatchObject({ specialist: 'replacement-planner', status: 'running' });
    const plan = revision(state);
    transition(
      state,
      {
        kind: 'report',
        group: work.slug,
        seq: planner.seq,
        report: { verdict: 'done', feedback: null, summary: 'Replacement plan', plan },
      },
      3600,
    );
    expect(planner.report?.plan).toEqual(plan);
  });

  it('P9-09: does not count a planner the unplanned group has already passed', () => {
    const request = managedRequest();
    const steps = request.config.pipelines[0]!.steps;
    steps.splice(1, 0, { ...steps[0]!, id: 'plan-later' });
    const state = managedRun(request);
    const work = state.groups[0]!;
    step(state);
    finish(state, 'done', { slug: work.slug });
    step(state, 2500);
    expect(work.attempts.at(-1)).toMatchObject({ stepId: 'plan-later', status: 'running' });
    const before = structuredClone(state);
    const next = plannerVariant(request, 'plan-later');
    expect(() =>
      transition(state, { kind: 'variant_set', variant: 'new-runs-off', config: next }, 3000),
    ).toThrow('managed_implementation: requires a preceding read-only planner');
    expect(state).toEqual(before);
  });

  it.each(['template', 'explicit'] as const)(
    'P9-19: %s does not count an unchanged planner after its empty done report but before exit',
    (mode) => {
      const request = mode === 'template' ? managedRequest() : input();
      const steps = request.config.pipelines[0]!.steps;
      steps.splice(1, 0, { ...steps[0]!, id: 'plan-later' });
      const state = mode === 'template' ? managedRun(request) : createRun(request);
      const work = state.groups[0]!;
      step(state);
      const first = work.attempts[0]!;
      transition(
        state,
        {
          kind: 'report',
          group: work.slug,
          seq: first.seq,
          report: { verdict: 'done', summary: 'No plan here', feedback: null },
        },
        2000,
      );
      expect(first).toMatchObject({ status: 'running', report: { verdict: 'done' } });
      const before = structuredClone(state);
      const next = plannerVariant(request, 'plan-later');
      const change = () =>
        transition(state, { kind: 'variant_set', variant: 'new-runs-off', config: next }, 2100);
      expect(change).toThrow(/read-only planner/);
      expect(state).toEqual(before);
      next.specialists.find((item) => item.slug === 'replacement-planner')!.permissions = 'read';
      expect(change()).toEqual([]);
      transition(
        state,
        {
          kind: 'attempt_exited',
          group: work.slug,
          seq: first.seq,
          exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
        },
        2200,
      );
      step(state, 2300);
      expect(work.attempts.at(-1)).toMatchObject({
        stepId: 'plan-later',
        specialist: 'replacement-planner',
        status: 'running',
      });
    },
  );

  it.each(['template', 'explicit'] as const)(
    'P9-20: %s checks the replacement planner route against the saved pin before restart',
    (mode) => {
      const request = { ...(mode === 'template' ? managedRequest() : input()), provider: 'saved' };
      addTestProviders(request);
      // A later eligible planner is not reachable if the replacement cannot be issued.
      const steps = request.config.pipelines[0]!.steps;
      steps.splice(1, 0, { ...steps[0]!, id: 'plan-later' });
      const state = mode === 'template' ? managedRun(request) : createRun(request);
      step(state);
      const work = state.groups[0]!;
      const first = work.attempts[0]!;
      const before = structuredClone(state);
      const next = plannerVariant(request);
      const replacement = next.specialists.find((item) => item.slug === 'replacement-planner')!;
      replacement.permissions = 'read';
      replacement.runtimeChain = 'planner-route';
      const route: RuntimeChain = {
        slug: 'planner-route',
        name: 'Planner route',
        enabled: true,
        level: 'project',
        mode: 'by_provider',
        runtimes: [
          { provider: 'other', runtime: 'opencode', model: 'openai/planner', enabled: true },
        ],
      };
      next.chains.push(route);
      const change = () =>
        transition(state, { kind: 'variant_set', variant: 'new-runs-off', config: next }, 3000);
      expect(change).toThrow(/compatible runtime route/);
      expect(state).toEqual(before);
      route.runtimes.push({ ...route.runtimes[0]!, provider: 'saved' });
      expect(change()).toEqual([
        { kind: 'stop_attempt', run: state.run.id, group: work.slug, seq: first.seq },
      ]);
      step(state, 3500);
      expect(work.attempts.at(-1)).toMatchObject({
        specialist: replacement.slug,
        provider: 'saved',
        status: 'running',
      });
    },
  );

  it.each([false, true])(
    'P9-34: an empty report needs an issuable next planner (saved route: %s)',
    (compatible) => {
      const request = { ...managedRequest(), provider: 'saved' };
      addTestProviders(request);
      const steps = request.config.pipelines[0]!.steps;
      steps.splice(1, 0, { ...steps[0]!, id: 'plan-later' });
      const state = managedRun(request);
      const work = state.groups[0]!;
      step(state);
      const first = work.attempts[0]!;
      const next = plannerVariant(request, 'plan-later');
      const replacement = next.specialists.find((item) => item.slug === 'replacement-planner')!;
      replacement.permissions = 'read';
      replacement.runtimeChain = 'planner-route';
      next.chains.push({
        slug: 'planner-route',
        name: 'Planner route',
        enabled: true,
        level: 'project',
        mode: 'by_provider',
        runtimes: [
          {
            provider: compatible ? 'saved' : 'other',
            runtime: 'opencode',
            model: 'openai/planner',
            enabled: true,
          },
        ],
      });
      // This change need not stop A: A can still author the plan itself.
      expect(
        transition(state, { kind: 'variant_set', variant: 'new-runs-off', config: next }, 2000),
      ).toEqual([]);
      const report = { verdict: 'done' as const, summary: 'Plan', feedback: null };
      const event = { kind: 'report' as const, group: work.slug, seq: first.seq, report };
      if (!compatible) {
        expect(() => transition(state, event, 2100)).toThrow(/requires a structured plan revision/);
        expect(first).toMatchObject({ status: 'running', report: null });
        transition(state, { ...event, report: { ...report, plan: revision(state) } }, 2101);
        expect(first.report?.plan).toBeDefined();
        return;
      }
      transition(state, event, 2100);
      transition(
        state,
        {
          kind: 'attempt_exited',
          group: work.slug,
          seq: first.seq,
          exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
        },
        2200,
      );
      step(state, 2300);
      const second = work.attempts.at(-1)!;
      expect(second).toMatchObject({ stepId: 'plan-later', provider: 'saved', status: 'running' });
      transition(
        state,
        { ...event, seq: second.seq, report: { ...report, plan: revision(state) } },
        2400,
      );
      expect(second.report?.plan).toBeDefined();
    },
  );

  it('P9-21: sends frozen criteria once to the dispatched planner on another step', () => {
    const request = managedRequest();
    const steps = request.config.pipelines[0]!.steps;
    steps.splice(1, 0, { ...steps[0]!, id: 'plan-later', specialist: 'coder' });
    const state = managedRun(request);
    step(state);
    const work = state.groups[0]!;
    const next = plannerVariant(request, 'plan-later');
    next.specialists.find((item) => item.slug === 'replacement-planner')!.permissions = 'read';
    next.pipelines[0]!.steps[0]!.specialist = 'coder';
    transition(state, { kind: 'variant_set', variant: 'new-runs-off', config: next }, 3000);
    step(state, 3500);
    expect(work.attempts.at(-1)).toMatchObject({ stepId: 'plan', specialist: 'coder' });
    finish(state, 'done', { slug: work.slug, now: 3600 });
    step(state, 3700);
    const planner = work.attempts.at(-1)!;
    expect(planner).toMatchObject({
      stepId: 'plan-later',
      specialist: 'replacement-planner',
      status: 'running',
    });
    expect(planner.input.prompt).toContain('Re-check assumptions');
    expect(planner.input.prompt.split(managedTemplate.criteria[0]!)).toHaveLength(2);
    const plan = revision(state);
    transition(
      state,
      {
        kind: 'report',
        group: work.slug,
        seq: planner.seq,
        report: { verdict: 'done', summary: 'Moved plan', feedback: null, plan },
      },
      3800,
    );
    expect(planner.report?.plan).toEqual(plan);
  });

  it('P9-09: checks the proposed managed executor against the saved provider before mutation', () => {
    const request = { ...managedRequest(), provider: 'saved' };
    addTestProviders(request);
    const state = managedRun(request);
    step(state);
    const before = structuredClone(state);
    const next = structuredClone(request.config);
    next.defaultProvider = { slug: 'other', level: 'project' };
    next.pipelines[0]!.steps.find((item) => item.id === 'code')!.agent = {
      runtimeChain: 'proposed',
    };
    const chain: RuntimeChain = {
      slug: 'proposed',
      name: 'Proposed',
      enabled: true,
      level: 'project',
      mode: 'by_provider',
      runtimes: [{ provider: 'other', runtime: 'claude', model: 'sonnet', enabled: true }],
    };
    next.chains.push(chain);
    const change = () =>
      transition(state, { kind: 'variant_set', variant: 'proposed', config: next }, 3000);
    expect(change).toThrow(
      'managed_implementation: the implementation chain has no route for provider saved',
    );
    expect(state).toEqual(before);

    chain.runtimes.push({ provider: 'saved', runtime: 'codex', model: null, enabled: true });
    expect(change).toThrow(
      'managed_implementation: an eligible implementation chain route does not support managed units',
    );
    expect(state).toEqual(before);

    chain.runtimes[1] = {
      provider: 'saved',
      runtime: 'opencode',
      model: 'anthropic/sonnet',
      enabled: true,
    };
    expect(change()).toEqual([]);
    expect(state.run.variant).toBe('proposed');
    expect(state.run.provider).toBe('saved');
    expect(stepsOf(state.run, state.groups[0]!).find((item) => item.id === 'code')?.agent).toEqual({
      runtimeChain: 'proposed',
    });
  });

  it('refuses a finished run', () => {
    const state = run(1, { configText: TEXT });
    state.run.finishedAt = 2000;
    expect(() => switchTo(state, 'strong')).toThrow('run run000000001 is finished');
    expect(state.run.variant).toBe('default');
  });

  it('allows a finished run with a failed group: it can be retried with another variant', () => {
    const state = run(1, { configText: TEXT, skip: ['plan'] });
    state.run.finishedAt = 2000;
    group(state).status = 'failed';
    group(state).pending = { stepIndex: 0, feedback: null, humanAnswer: null, resume: true };
    switchTo(state, 'strong');
    expect(state.run.variant).toBe('strong');
    expect(group(state).pending?.resume).toBe(false);
  });

  it('refuses a pipeline that lost a step of the run and changes nothing', () => {
    const state = runningCode();
    const before = JSON.stringify(state);
    const renamed = TEXT.replace('id: code,', 'id: build,')
      .replace('goto: code', 'goto: build')
      .replaceAll('            code: {', '            build: {');
    expect(() => switchTo(state, 'strong', renamed)).toThrow(
      'pipeline `feature` changed since the run started: step `code` is gone',
    );
    expect(JSON.stringify(state)).toBe(before);
  });

  it('refuses a pipeline that lost its split', () => {
    const state = run(1, { configText: TEXT, pipeline: 'epic', split: true });
    const without = config(TEXT);
    findPipeline(without, 'epic')!.split = null;
    const before = JSON.stringify(state);
    expect(() =>
      transition(state, { kind: 'variant_set', variant: 'strong', config: without }, 3000),
    ).toThrow('pipeline `epic` changed since the run started: the split is gone');
    expect(JSON.stringify(state)).toBe(before);
  });
});

describe('the reason of a variant change', () => {
  it('names both variants', () => {
    expect(describeFailReason({ kind: 'variant', from: 'default', to: 'strong' })).toBe(
      'variant changed: default → strong',
    );
  });
});
