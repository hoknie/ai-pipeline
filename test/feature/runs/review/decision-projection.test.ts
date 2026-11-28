import { describe, expect, it } from 'vitest';
import { userMessage } from '../../../../src/feature/agents/types/index.ts';
import { buildInput, findingsText } from '../../../../src/feature/runs/types/index.ts';
import { transition } from '../../../../src/feature/runs/machine/index.ts';
import { reviewQuestion } from '../../../../src/feature/runs/machine/texts.ts';
import { atReview, code, CONFIG, finding, group, review, revision, step } from './helpers.ts';

describe('accepted decision question projections', () => {
  it('preserves historical positions after the live registry changes', () => {
    const state = atReview(CONFIG.replace('max_rounds: 8', 'max_rounds: 1'));
    const defects = [
      finding('FIRST', { file: 'first.ts' }),
      finding('SECOND', { file: 'second.ts' }),
    ];
    review(state, defects);
    revision(state, defects);
    const current = group(state);
    transition(
      state,
      { kind: 'answer', group: 'group-1', answer: 'первый исключаем, второй обязателен' },
      3000,
    );
    const canonical = structuredClone(current.decisions);
    // The current registry is no longer the list the person answered.
    const later = structuredClone(current.attempts.at(-1)!);
    later.seq += 1;
    later.report!.review!.findings = [finding('THIRD')];
    current.attempts.push(later);
    const input = buildInput(state.run, current, current.pending!);
    expect(input.decisions[0]!.question).toContain('1. [FIRST] first.ts; 2. [SECOND] second.ts');
    expect(input.decisions[0]!.answer).toBe('первый исключаем, второй обязателен');
    expect(current.decisions).toEqual(canonical);
    expect(userMessage(input)).toContain(`attempt ${canonical[0]!.attemptSeq}`);
  });
  it('pins the exhaustion answer without duplicating or reviving its saved finding snapshot', () => {
    const state = atReview(CONFIG.replace('max_rounds: 8', 'max_rounds: 1'));
    const defect = finding('R1', {
      scenario: 'EXHAUSTED_SCENARIO',
      evidence: 'EXHAUSTED_EVIDENCE',
    });
    review(state, [defect]);
    revision(state, [defect]);
    const current = group(state);
    expect(current.humanOnly).toBe('review_cycle');
    expect(current.question).toContain(findingsText([defect]));
    transition(
      state,
      {
        kind: 'answer',
        group: 'group-1',
        answer: 'Authorize one more attempt; preserve all raw values.',
      },
      3000,
    );
    const canonical = structuredClone(current.decisions);
    const from = current.attempts.findLast((attempt) => attempt.stepId === 'code')!;
    from.generation = from.seq;
    from.input.decisionDelivery = { generation: from.generation, count: 0 };
    for (const prior of [from, undefined]) {
      const input = buildInput(state.run, current, current.pending!, prior);
      const text = userMessage(input);
      expect(input.decisions[0]!.question).toContain('Counters are not reset.');
      expect(input.decisions[0]!.question).not.toContain('EXHAUSTED_SCENARIO');
      expect(text.split('EXHAUSTED_SCENARIO')).toHaveLength(2);
      expect(text.split('EXHAUSTED_EVIDENCE')).toHaveLength(2);
      expect(text).toContain(canonical[0]!.answer);
    }
    step(state);
    code(state);
    step(state);
    review(state, [], ['R1']);
    current.pending = { stepIndex: 1, resume: false, feedback: null, humanAnswer: null };
    for (const prior of [from, undefined]) {
      const text = userMessage(buildInput(state.run, current, current.pending, prior));
      expect(text).toContain(canonical[0]!.answer);
      expect(text).not.toContain('EXHAUSTED_SCENARIO');
      expect(text).not.toContain('EXHAUSTED_EVIDENCE');
    }
    expect(current.decisions).toEqual(canonical);
    expect(current.decisions[0]!.question).toContain('EXHAUSTED_EVIDENCE');
  });

  it('projects duplicated defect fragments only inside an exact daemon manual-review wrapper', () => {
    const state = atReview();
    const defect = finding('R1', { scenario: 'QUOTED_SCENARIO', evidence: 'QUOTED_EVIDENCE' });
    review(state, [defect]);
    const current = group(state);
    const asking = current.attempts.find((attempt) => attempt.stepId === 'code')!;
    asking.input.humanReview = true;
    asking.report!.summary = `Useful completed migration.\n${findingsText([defect])}`;
    const question = reviewQuestion('Coder', asking.report!.summary);
    current.decisions.push({
      stepId: 'code',
      attemptSeq: asking.seq,
      question,
      answer: 'Keep the migration and all original constraints.',
      by: 'human',
    });
    const input = buildInput(state.run, current, current.pending!);
    expect(input.decisions[0]!.question).toContain('Useful completed migration.');
    expect(input.decisions[0]!.question).not.toContain('QUOTED_SCENARIO');
    expect(input.decisions[0]!.question).not.toContain('QUOTED_EVIDENCE');
    expect(input.decisions[0]!.question).toContain('[R1]');
    expect(userMessage(input).split('QUOTED_EVIDENCE')).toHaveLength(2);
    expect(current.decisions[0]!.question).toBe(question);
  });

  it('never edits arbitrary question text or human answers, even when they quote old findings', () => {
    const state = atReview();
    const defect = finding();
    review(state, [defect]);
    const current = group(state);
    const asking = current.attempts.at(-1)!;
    current.decisions.push({
      stepId: 'review',
      attemptSeq: asking.seq,
      question: `Keep this human-authored constraint: ${findingsText([defect])}`,
      answer: `Do not reinterpret this answer: ${defect.evidence}`,
      by: 'human',
    });
    const input = buildInput(state.run, current, current.pending!);
    expect(input.decisions).toEqual(current.decisions);
  });
});
