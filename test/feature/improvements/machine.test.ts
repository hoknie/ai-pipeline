import { describe, expect, it } from 'vitest';
import { transition } from '../../../src/feature/improvements/machine/index.ts';
import type {
  ImprovementEvent,
  ImprovementStage,
} from '../../../src/feature/improvements/types/index.ts';
import { events, state } from './fixtures.ts';

const stages: ImprovementStage[] = [
  'observed',
  'analyzing',
  'hypothesis',
  'generating',
  'candidate',
  'probing',
  'evaluated',
  'awaiting_decision',
  'waiting',
  'paused',
  'insufficient',
  'unsafe',
  'accepted',
  'rejected',
  'cancelled',
  'stale',
  'failed',
];
const expected = {
  analyze: 'observed',
  hypothesize: 'analyzing',
  generate: 'hypothesis',
  candidate: 'generating',
  probe: 'candidate',
  evaluate: 'probing',
  propose: 'evaluated',
  decide: 'awaiting_decision',
};

describe('improvement transition', () => {
  it('checks every forward edge against every stage without mutating input', () => {
    for (const stage of stages)
      for (const event of events()) {
        const input = {
          ...state(),
          stage,
          evaluation: { outcome: 'positive' as const, comparisonRef: 'comparison' },
        };
        const before = structuredClone(input);
        if (expected[event.type as keyof typeof expected] === stage)
          expect(transition(input, event, 'automatic_probes').stage).not.toBe(stage);
        else expect(() => transition(input, event, 'automatic_probes')).toThrow();
        expect(input).toEqual(before);
      }
  });

  it('permits suspension and abort only from unfinished stages and resumes only from saved from', () => {
    for (const stage of stages) {
      const input = { ...state(), stage };
      for (const type of ['pause', 'wait', 'cancel', 'stale', 'fail'] as const) {
        const event = { type, reason: { code: 'limit' }, nextAt: 100 };
        if (stages.indexOf(stage) < 8) {
          const result = transition(input, event, 'automatic_probes');
          expect(result.stage).toBe(
            {
              pause: 'paused',
              wait: 'waiting',
              cancel: 'cancelled',
              stale: 'stale',
              fail: 'failed',
            }[type],
          );
          if (type === 'pause' || type === 'wait') {
            expect(result.suspended).toEqual({
              from: stage,
              reason: { code: 'limit' },
              nextAt: 100,
            });
            expect(transition(result, { type: 'resume' }, 'automatic_probes').stage).toBe(stage);
            expect(() => transition(result, { type: 'resume' }, 'off')).toThrow();
          }
        } else if (['waiting', 'paused'].includes(stage) && !['pause', 'wait'].includes(type)) {
          expect(transition(input, event, 'off').stage).toBe(
            {
              cancel: 'cancelled',
              stale: 'stale',
              fail: 'failed',
              pause: 'paused',
              wait: 'waiting',
            }[type],
          );
        } else expect(() => transition(input, event, 'automatic_probes')).toThrow();
      }
      expect(() => transition(input, { type: 'resume' }, 'automatic_probes')).toThrow();
    }
  });

  it('stops proposals at hypothesis and blocks all work in off', () => {
    for (const event of events().slice(1)) {
      const stage = expected[event.type as keyof typeof expected] as ImprovementStage;
      const input = {
        ...state(),
        stage,
        evaluation: { outcome: 'positive' as const, comparisonRef: 'comparison' },
      };
      expect(() => transition(input, event, 'off')).toThrow();
      if (['analyze', 'hypothesize'].includes(event.type))
        expect(transition(input, event, 'proposals')).toBeDefined();
      else expect(() => transition(input, event, 'proposals')).toThrow();
    }
  });

  it('requires saved positive evidence for proposal; unsafe and insufficient can only conclude', () => {
    const proposal = events()[7]!;
    for (const outcome of ['unsafe', 'insufficient'] as const) {
      const input = { ...state(), stage: 'probing' as const };
      const evaluated = transition(
        input,
        { type: 'evaluate', outcome, comparisonRef: 'comparison' },
        'automatic_probes',
      );
      expect(evaluated.stage).toBe('evaluated');
      expect(() => transition(evaluated, proposal, 'automatic_probes')).toThrow();
      const terminal = transition(evaluated, { type: 'conclude', outcome }, 'automatic_probes');
      expect(terminal.stage).toBe(outcome);
      for (const event of events())
        expect(() => transition(terminal, event, 'automatic_probes')).toThrow();
    }
    expect(() =>
      transition({ ...state(), stage: 'evaluated' }, proposal, 'automatic_probes'),
    ).toThrow();
    const bad: ImprovementEvent = { type: 'conclude', outcome: 'unsafe' };
    expect(() => transition({ ...state(), stage: 'evaluated' }, bad, 'automatic_probes')).toThrow();
  });
});
