import { describe, expect, it } from 'vitest';
import { userMessage } from '../../../../src/feature/agents/types/index.ts';
import { buildInput, findingsText } from '../../../../src/feature/runs/types/index.ts';
import { atReview, finding, group, review } from './helpers.ts';
import { reviewQuestion } from '../../../../src/feature/runs/machine/texts.ts';

describe('managed prompt constraint preservation', () => {
  it('preserves negation in an approved statement even when evidence is one common word', () => {
    const state = atReview();
    review(state, [finding('R1', { evidence: 'not' })]);
    const current = group(state);
    const asking = current.attempts.find((attempt) => attempt.stepId === 'code')!;
    asking.input.humanReview = true;
    asking.report!.summary = 'Do not normalize null\nnot\nwithout explicit approval';
    const question = reviewQuestion('Coder', asking.report!.summary);
    current.decisions.push({
      stepId: 'code',
      attemptSeq: asking.seq,
      question,
      answer: 'Approved',
      by: 'human',
    });
    const input = buildInput(state.run, current, current.pending!);
    expect(input.decisions[0]!.question).toBe(question);
    expect(userMessage(input)).toContain('Do not normalize null');
    expect(input.previous.find((item) => item.stepId === 'code')!.summary).toContain('\nnot\n');
  });

  it('keeps the useful done and accepted implementation when a later question loses its session', () => {
    const state = atReview();
    review(state, [finding()]);
    const current = group(state);
    const done = current.attempts.find((attempt) => attempt.stepId === 'code')!;
    const question = structuredClone(done);
    question.seq = current.attempts.at(-1)!.seq + 1;
    question.report = {
      verdict: 'needs_human',
      summary: 'Question only',
      feedback: 'Which scope?',
    };
    current.attempts.push(question);
    current.decisions.push({
      stepId: 'code',
      attemptSeq: question.seq,
      question: 'Which scope?',
      answer: 'Preserve null',
      by: 'human',
    });
    const input = buildInput(state.run, current, current.pending!);
    expect(input.previous.find((item) => item.stepId === 'code')!.summary).toBe(
      done.report!.summary,
    );
    expect(input.previous.some((item) => item.summary === 'Question only')).toBe(false);
    expect(input.review!.implementation).toEqual(done.report!.implementation);
    const text = userMessage(input);
    expect(text).toContain('all tests passed after the final edit');
    expect(text).toContain('Which scope?');
    expect(text).toContain('Preserve null');
  });
  it('does not delete finding vocabulary embedded in useful outcomes or manual-review context', () => {
    const state = atReview();
    const defect = finding('R1', { expected: 'null', evidence: 'type' });
    review(state, [defect]);
    const current = group(state);
    const coder = current.attempts.find((attempt) => attempt.stepId === 'code')!;
    const outcome = 'Preserved nullable types and explicit null values.';
    coder.report!.summary = `${outcome}\n${findingsText([defect])}`;
    const before = structuredClone(current.attempts);
    const input = buildInput(state.run, current, current.pending!);
    expect(input.previous.find((previous) => previous.stepId === 'code')!.summary).toBe(outcome);
    expect(userMessage(input)).toContain(outcome);
    expect(current.attempts).toEqual(before);
  });

  it('keeps reviewer feedback that adds constraints rather than duplicating findings', () => {
    const state = atReview();
    review(state, [finding()]);
    const current = group(state);
    const feedback = 'Preserve the public API; do not introduce a new dependency.';
    current.attempts.at(-1)!.report!.feedback = feedback;
    current.pending!.feedback = feedback;
    const input = buildInput(state.run, current, current.pending!);
    expect(input.feedback).toBe(feedback);
    expect(userMessage(input)).toContain(feedback);
  });

  it('keeps full-history lookup and review rules available after exact continuation', () => {
    const state = atReview();
    review(state, [finding()]);
    const current = group(state);
    const from = current.attempts.at(-1)!;
    from.generation = from.seq;
    from.input.decisionDelivery = { generation: from.generation, count: 0 };
    current.pending = { stepIndex: 2, resume: true, feedback: null, humanAnswer: null };
    const input = buildInput(state.run, current, current.pending, from);
    expect(input.continuation).toBeDefined();
    const text = userMessage(input);
    expect(text).toContain('`swarm_run_show`');
    expect(text).toContain(`run ${state.run.id}, group ${current.slug}`);
    expect(text).toContain('do not reconstruct missing finding IDs');
    expect(text).toContain('stable IDs');
    expect(text).toContain('missed or regression');
    expect(text).toContain('not minor suggestions');
  });
});
