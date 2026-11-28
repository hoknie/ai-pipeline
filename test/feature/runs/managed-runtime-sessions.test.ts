import { describe, expect, it } from 'vitest';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { systemPrompt } from '../../../src/feature/agents/types/index.ts';
import { specialistOfStep, stepsOf } from '../../../src/feature/runs/types/index.ts';
import { finish, group, run, runningAttempt, step } from './helpers.ts';

const configFor = (runtime: string) => `swarm:
  specialists:
    coder: { name: Coder, runtime: ${runtime} }
    reviewer: { name: Reviewer, runtime: ${runtime} }
  pipelines:
    feature:
      steps:
        - { id: code, specialist: coder }
        - { id: review, specialist: reviewer, on_reject: { goto: code, max_rounds: 5, review: { stagnant_rounds: 5 } } }
`;

describe.each(['claude', 'opencode'])('%s managed generation selection', (runtime) => {
  it('isolates the first managed participant even without a resume intention, leaving legacy unchanged', () => {
    const state = run(1, { configText: configFor(runtime) });
    expect(group(state).pending?.managedResume).toBeUndefined();
    step(state);
    expect(runningAttempt(state)).toMatchObject({ generation: 1, resumeSession: null });
    const legacy = run(1, {
      configText: configFor(runtime).replace(', review: { stagnant_rounds: 5 }', ''),
    });
    step(legacy);
    expect(runningAttempt(legacy)).toMatchObject({ generation: null, resumeSession: null });
  });

  it('persists a full-input fallback through the machine without changing the assigned revision', () => {
    const state = run(1, { configText: configFor(runtime) });
    step(state);
    finish(state, 'needs_human', { feedback: 'Continue?' });
    transition(state, { kind: 'answer', group: 'group-1', answer: 'Keep raw values' }, 2500);
    step(state);
    const current = runningAttempt(state);
    expect(current.resumeSession).toBe('session-1');
    expect(current.generation).toBe(1);
    const assignment = structuredClone(current.input.review);
    current.input.registryProject = { path: 'org/project', server: 'remote-registry' };
    transition(
      state,
      { kind: 'conversation_unavailable', group: 'group-1', seq: current.seq },
      3500,
    );
    expect(current).toMatchObject({ generation: 2, resumeSession: null, sessionId: null });
    expect(current.input.continuation).toBeUndefined();
    expect(current.input.prompt).toContain('task 1');
    expect(current.input.review).toEqual(assignment);
    expect(current.input.registryProject).toEqual({
      path: 'org/project',
      server: 'remote-registry',
    });
    const specialist = specialistOfStep(
      state.run,
      group(state),
      stepsOf(state.run, group(state))[0]!,
    )!;
    expect(systemPrompt(specialist, current.input)).toContain('org/project');
    expect(systemPrompt(specialist, current.input)).toContain('remote-registry');
    expect(group(state).attempts).toHaveLength(2);
  });

  it('reroutes an unproven review to implementation without spending review budget', () => {
    const state = run(1, { configText: configFor(runtime) });
    group(state).pending!.stepIndex = 1;
    const budget = structuredClone(group(state).rejections);
    step(state);
    expect(runningAttempt(state).stepId).toBe('code');
    expect(group(state).rejections).toEqual(budget);
  });

  it('retries a refused reviewer with a new seq while preserving its implementation revision and budget', () => {
    const state = run(1, { configText: configFor(runtime) });
    step(state);
    const implementation = runningAttempt(state);
    implementation.status = 'finished';
    delete implementation.awaitingExit;
    implementation.finishedAt = 1500;
    implementation.report = {
      verdict: 'done',
      summary: 'ready',
      feedback: null,
      handoff: 'accepted',
      implementation: { files: ['out.ts'], resolutions: [], checks: [] },
    };
    group(state).pending = { stepIndex: 1, resume: false, feedback: null, humanAnswer: null };
    group(state).status = 'queued';
    step(state, 1600);
    finish(state, 'needs_human', { feedback: 'Confirm scope' });
    transition(
      state,
      { kind: 'answer', group: group(state).slug, answer: 'Keep raw values' },
      2500,
    );
    step(state, 2600);
    const refused = runningAttempt(state);
    const revision = structuredClone(refused.input.review?.revision);
    const budget = structuredClone(group(state).rejections);
    group(state).humanOnly = 'review_cycle';
    transition(
      state,
      { kind: 'conversation_refused', group: group(state).slug, seq: refused.seq },
      2700,
    );
    expect(group(state).humanOnly).toBe('review_cycle');
    step(state, 2800);
    const replacement = runningAttempt(state);
    expect(replacement.seq).toBe(refused.seq + 1);
    expect(replacement.resumeSession).toBeNull();
    expect(replacement.input.review?.revision).toEqual(revision);
    expect(replacement.input.review?.revision?.implementationSeq).toBe(implementation.seq);
    expect(group(state).rejections).toEqual(budget);
    expect(
      replacement.input.decisions.some((decision) => decision.answer === 'Keep raw values'),
    ).toBe(true);
  });
});
