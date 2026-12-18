import { describe, expect, it } from 'vitest';
import { systemPrompt, userMessage } from '../../../../src/feature/agents/types/index.ts';
import {
  buildInput,
  findingsText,
  specialistOfStep,
  stepsOf,
} from '../../../../src/feature/runs/types/index.ts';
import { atReview, code, finding, group, review, step } from './helpers.ts';

function rejected() {
  const state = atReview();
  group(state).task = 'UNIQUE_TASK_CONTEXT '.repeat(100);
  const defect = finding('R1', {
    scenario: 'UNIQUE_SCENARIO',
    expected: 'UNIQUE_EXPECTED',
    evidence: 'UNIQUE_EVIDENCE',
  });
  review(state, [defect]);
  const from = group(state).attempts.findLast((attempt) => attempt.stepId === 'code')!;
  from.generation = from.seq;
  from.sessionId = 'exact-code-session';
  from.input.decisionDelivery = { generation: from.generation, count: from.input.decisionCount! };
  from.report!.summary = defect.scenario;
  const last = group(state).attempts.at(-1)!;
  last.report!.summary = defect.scenario;
  last.report!.feedback = defect.scenario;
  group(state).pending!.feedback = defect.scenario;
  return { state, from };
}

describe('managed handoff rendered messages', () => {
  it('sends one ledger, no own check evidence, and a smaller exact continuation', () => {
    const { state, from } = rejected();
    const current = group(state);
    const full = buildInput(state.run, current, current.pending!);
    const delta = buildInput(state.run, current, current.pending!, from);
    const fullText = userMessage(full);
    const deltaText = userMessage(delta);
    expect(fullText).toContain('UNIQUE_TASK_CONTEXT');
    expect(deltaText).not.toContain('UNIQUE_TASK_CONTEXT');
    expect(deltaText).not.toContain('Previous steps');
    expect(deltaText.length).toBeLessThan(fullText.length);
    for (const text of [fullText, deltaText]) {
      for (const fragment of ['UNIQUE_SCENARIO', 'UNIQUE_EXPECTED', 'UNIQUE_EVIDENCE'])
        expect(text.split(fragment)).toHaveLength(2);
    }
    expect(fullText).toContain('all tests passed after the final edit');
    expect(deltaText).not.toContain('all tests passed after the final edit');
    // Rendering must not mutate or weaken the canonical assignment used for validation.
    expect(delta.review?.implementation).toEqual(full.review?.implementation);
    expect(delta.review?.findings).toEqual(full.review?.findings);
  });

  it('gives the reviewer fresh implementation evidence and closure instructions', () => {
    const { state } = rejected();
    const current = group(state);
    const from = current.attempts.findLast((attempt) => attempt.stepId === 'review')!;
    from.generation = from.seq;
    from.input.decisionDelivery = { generation: from.generation, count: from.input.decisionCount! };
    step(state);
    code(state);
    const full = buildInput(state.run, current, current.pending!);
    const delta = buildInput(state.run, current, current.pending!, from);
    for (const input of [full, delta]) {
      const text = userMessage(input);
      expect(text).toContain('all tests passed after the final edit');
      expect(text).toContain('Preserve raw fields until explicit edit');
      expect(text.split('UNIQUE_SCENARIO')).toHaveLength(2);
    }
    const instructions = userMessage(full);
    expect(instructions).toContain('confirm each closure in resolved with evidence');
    expect(instructions).toContain('repeat of the full gate needs a concrete reason');
    expect(instructions).toContain('Investigate possible regressions');
  });

  it('preserves useful latest implementation outcomes while removing repeated finding fragments', () => {
    const { state, from } = rejected();
    from.report!.summary = `UNIQUE_USEFUL_OUTCOME: migrated the database.\n${findingsText(group(state).attempts.at(-1)!.report!.review!.findings)}`;
    const current = group(state);
    const text = userMessage(buildInput(state.run, current, current.pending!));
    expect(text).toContain('UNIQUE_USEFUL_OUTCOME: migrated the database.');
    expect(text.split('UNIQUE_SCENARIO')).toHaveLength(2);
    expect(from.report!.summary).toContain('UNIQUE_SCENARIO');
  });

  it('fails closed to full input without a delivered position or exact prior session', () => {
    const { state, from } = rejected();
    const current = group(state);
    for (const change of [
      () => {
        delete from.input.decisionDelivery;
      },
      () => {
        from.input.decisionCount = 0;
        from.input.decisionDelivery = { generation: from.generation!, count: 0 };
        from.sessionId = null;
      },
      () => {
        from.sessionId = 'exact';
        from.generation = null;
      },
    ]) {
      change();
      const input = buildInput(state.run, current, current.pending!, from);
      expect(input.continuation).toBeUndefined();
      expect(userMessage(input)).toContain('UNIQUE_TASK_CONTEXT');
    }
  });

  it('retains early and late constraints across 25 attempts, reload and new generations', () => {
    const { state, from } = rejected();
    const current = group(state);
    current.decisions.push({
      stepId: 'plan',
      question: 'First?',
      answer: 'EARLY_CONSTRAINT',
      by: 'human',
    });
    from.input.decisionCount = 1;
    from.input.decisionDelivery = { generation: from.generation!, count: 1 };
    from.input.decisions = structuredClone(current.decisions);
    for (let i = 0; i < 25; i++)
      current.attempts.unshift({
        ...structuredClone(from),
        seq: -i,
        report: { verdict: 'done', summary: `OLD_SUMMARY_${i}`, feedback: null },
      });
    current.decisions.push({
      stepId: 'code',
      question: 'Last?',
      answer: 'LATE_CONSTRAINT',
      by: 'human',
    });
    const restored = structuredClone(state);
    const restoredGroup = group(restored);
    const restoredFrom = restoredGroup.attempts.find((attempt) => attempt.seq === from.seq)!;
    const before = structuredClone(restoredGroup.attempts);
    for (const prior of [restoredFrom, undefined]) {
      const input = buildInput(restored.run, restoredGroup, restoredGroup.pending!, prior);
      const text = userMessage(input);
      for (const constraint of ['EARLY_CONSTRAINT', 'LATE_CONSTRAINT'])
        expect(text.split(constraint)).toHaveLength(2);
      expect(text).not.toContain('OLD_SUMMARY_');
    }
    expect(restoredGroup.attempts).toEqual(before);
  });

  it('pins human constraints but delivers already accepted automatic decisions only once', () => {
    const { state, from } = rejected();
    const current = group(state);
    current.decisions.push({
      stepId: 'plan',
      question: 'Auto?',
      answer: 'OLD_AUTOMATIC',
      by: 'autopilot',
    });
    from.input.decisionCount = 1;
    from.input.decisionDelivery = { generation: from.generation!, count: 1 };
    current.decisions.push({
      stepId: 'plan',
      question: 'New?',
      answer: 'NEW_AUTOMATIC',
      by: 'observer',
    });
    const delta = buildInput(state.run, current, current.pending!, from);
    expect(userMessage(delta)).not.toContain('OLD_AUTOMATIC');
    expect(userMessage(delta)).toContain('NEW_AUTOMATIC');
    expect(delta.decisionCount).toBe(2);
  });

  it('never revives closed findings from older summaries after a generation change', () => {
    const { state } = rejected();
    const current = group(state);
    step(state);
    code(state);
    step(state);
    review(state, [], ['R1']);
    current.pending = { stepIndex: 1, feedback: null, humanAnswer: null, resume: false };
    const text = userMessage(buildInput(state.run, current, current.pending));
    expect(text).not.toContain('UNIQUE_SCENARIO');
    expect(text).not.toContain('UNIQUE_EXPECTED');
    expect(text).not.toContain('UNIQUE_EVIDENCE');
    expect(text).toContain('UNIQUE_TASK_CONTEXT');
  });

  it('sends strategy only when it changes since the exact participant input', () => {
    const { state, from } = rejected();
    const current = group(state);
    const strategy = {
      summary: 'UNIQUE_STRATEGY',
      slices: [{ title: 'Repair', acceptance: 'Gate passes' }],
    };
    current.attempts.at(-1)!.report!.strategy = strategy;
    const changed = buildInput(state.run, current, current.pending!, from);
    expect(userMessage(changed)).toContain('UNIQUE_STRATEGY');
    from.input.review!.strategy = structuredClone(strategy);
    const unchanged = buildInput(state.run, current, current.pending!, from);
    expect(userMessage(unchanged)).not.toContain('UNIQUE_STRATEGY');
    expect(unchanged.review?.strategy).toEqual(strategy);
  });

  it('instructs implementation to run the gate after the final edit without repeating defects in feedback', () => {
    const { state } = rejected();
    const current = group(state);
    const input = buildInput(state.run, current, current.pending!);
    const specialist = specialistOfStep(state.run, current, stepsOf(state.run, current)[1]!)!;
    expect(userMessage(input)).toContain('all required checks after the final edit before handoff');
    expect(userMessage(input)).toContain('sequential slices with acceptance criteria');
    expect(userMessage(input)).toContain('Reuse prior investigation');
    expect(userMessage(input)).toContain('Leave daemon-owned checks to delivery');
    expect(systemPrompt(specialist, input)).toContain('keep feedback a short pointer');
  });
});
