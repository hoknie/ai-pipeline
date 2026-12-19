import {
  reproduction,
  design,
  boundaries,
  finalCheck,
  justification,
  matrix,
} from './audit-fixtures.ts';
import { describe, expect, it } from 'vitest';
import { transition } from '../../../../src/feature/runs/machine/index.ts';
import { input, started } from '../unit-plan.helpers.ts';
import { finish, run } from '../helpers.ts';
import { complete, CONFIG, finding, group, report, runningAttempt, step } from './helpers.ts';
import { parseConfig } from '../../../../src/feature/swarm-config/services/index.ts';
import type { ReviewFinding } from '../../../../src/feature/agents/types/index.ts';
import { reviewMessage } from '../../../../src/feature/agents/types/review/message.ts';
import {
  implementationReportSchema,
  reviewReportSchema,
} from '../../../../src/presentation/ipc/contract/review/schemas.ts';

const risks = [
  {
    id: 'count',
    scenario: 'one reader and two receipts',
    expected: 'fresh for both',
    evidence: 'both rows checked',
  },
];
const coverage = [{ id: 'count', evidence: 'rendered both rows' }];
const base = { summary: 'Result', feedback: null, verdict: 'done' as const };
const configText = CONFIG.replace('stagnant_rounds: 2', 'protocol: cases, stagnant_rounds: 1');
const checks = [
  { command: 'npm run check', result: 'passed' as const, evidence: 'payload and neighbor' },
];
const proof = {
  matrix: reproduction,
  before: 'key missing',
  neighbor: 'explicit removal passes',
  check: checks[0]!.command,
};
const implementation = (ids: string[] = []) => ({
  files: ['form.ts'],
  risks,
  checks,
  resolutions: ids.map((id) => ({ id, change: 'keep raw', tests: 'rename passes', proof })),
});
function start(config = configText) {
  const state = run(1, { configText: config });
  step(state);
  expect(runningAttempt(state).input.prompt).toContain('risk matrix');
  finish(state, 'done');
  step(state);
  expect(runningAttempt(state).input.review?.audit?.stage).toBe('design');
  complete(state, { ...base, review: design });
  step(state);
  expect(runningAttempt(state).input.review?.audit?.matrix).toEqual(matrix);
  return state;
}
function submit(findings: ReviewFinding[], closed: string[] = [], owners = closed) {
  return {
    ...base,
    verdict: findings.length ? ('rejected' as const) : ('done' as const),
    review: {
      coverage,
      boundaries,
      finalCheck,
      findings: findings.map((f) => ({ ...f, cause: f.relatedTo ?? f.id, justification })),
      familyChecks: owners.map((id) => ({ id, evidence: 'checked all five paths' })),
      resolved: closed.map((id) => ({ id, evidence: 'verified original case' })),
    },
  };
}
it('advances only the validated repair directly to QA', () => {
  const state = start(
    configText
      .replace('max_rounds: 8', 'max_rounds: 1')
      .replace('protocol: cases', 'protocol: cases, advance_after_fix: true'),
  );
  complete(state, { ...base, implementation: implementation() });
  step(state);
  expect(runningAttempt(state).stepId).toBe('review');
  complete(state, submit([finding()]));
  step(state);
  expect(runningAttempt(state).stepId).toBe('code');
  complete(state, { ...base, implementation: implementation([finding().id]) });
  step(state);
  expect(runningAttempt(state).stepId).toBe('qa');
  expect(
    runningAttempt(state).input.previous.some((p) => p.summary.includes(finding().scenario)),
  ).toBe(true);
  complete(state, { ...base, verdict: 'rejected', feedback: 'test failed' });
  expect(group(state)).toMatchObject({ status: 'needs_human', humanOnly: 'request' });
});
function repair() {
  const state = start();
  complete(state, { ...base, implementation: implementation() });
  step(state);
  complete(state, submit([finding(), finding('R2', { scenario: 'remove' })]));
  step(state);
  return state;
}
describe('case review', () => {
  it('hydrates prior risk fields only from this assignment, with fresh evidence', () => {
    const state = repair();
    const result = implementation(['R1', 'R2']);
    const wire = (id: string) =>
      implementationReportSchema.parse({ ...result, risks: [{ id, evidence: 'checked again' }] });
    expect(() => report(state, { ...base, implementation: wire('new') })).toThrow(/risk/i);
    const current = runningAttempt(state);
    const submitted = wire('count');
    report(state, { ...base, implementation: implementationReportSchema.parse(submitted) });
    expect(current.report?.implementation?.risks).toEqual([
      { ...risks[0], evidence: 'checked again' },
    ]);
    expect(submitted.risks?.[0]?.scenario).toBe('');
  });
  it('skipping a design review never skips the implementation', () => {
    const state = run(1, { configText });
    step(state);
    finish(state, 'done');
    step(state);
    expect(runningAttempt(state).input.review?.audit?.stage).toBe('design');
    transition(state, { kind: 'step_skip', step: 'review', skip: true }, 2300);
    expect(step(state, 2350)).toEqual([]);
    transition(
      state,
      {
        kind: 'attempt_exited',
        group: group(state).slug,
        seq: group(state).attempts.at(-1)!.seq,
        exit: { sessionId: null, usage: null, failure: null, outsideChanges: [] },
      },
      2375,
    );
    step(state, 2400);
    expect(runningAttempt(state).stepId).toBe('code');
    expect(runningAttempt(state).input.review?.audit).toBeUndefined();
  });
  it('holds the writer until a valid design is accepted, even for a multi-unit run', () => {
    const request = input({ groups: [{ title: 'Group 1', task: 'implement units' }] });
    const policy = request.config.pipelines[0]!.steps.find((x) => x.id === 'review')!.onReject!
      .review!;
    policy.protocol = 'cases';
    policy.independentAudit = true;
    const { state, attempt } = started(request);
    expect(attempt.input.review?.audit?.stage).toBe('design');
    expect(attempt.input.singleUnit).toBeUndefined();
    expect(() =>
      report(state, {
        ...base,
        review: { ...design, matrix: [{ ...matrix[0]!, negative: 'rename' }] },
      }),
    ).toThrow(/distinct/);
    complete(state, { ...base, review: design });
    step(state);
    expect(runningAttempt(state).input.singleUnit).toBeDefined();
    expect(runningAttempt(state).input.review?.audit?.matrix).toEqual(matrix);
  });
  it('accepts earlier siblings and rejects forward or circular links', () => {
    const state = start();
    complete(state, { ...base, implementation: implementation() });
    step(state);
    const linked = finding('B', { scenario: 'second case', relatedTo: 'A' });
    expect(() => report(state, submit([linked, finding('A')]))).toThrow(/relatedTo/);
    expect(() => report(state, submit([finding('A', { relatedTo: 'A' })]))).toThrow(/relatedTo/);
    complete(state, submit([finding('A'), linked]));
    expect(group(state).pending?.recoveryFor).toBeUndefined();
  });
  it('requires independent boundaries, causal proof and final verification', () => {
    const state = start();
    complete(state, { ...base, implementation: implementation() });
    step(state);
    const send = submit([finding()]);
    for (const patch of [
      { boundaries: [] },
      { findings: [finding()] },
      { findings: [{ ...finding(), cause: 'R1' }] },
    ]) {
      expect(() => report(state, { ...send, review: { ...send.review, ...patch } })).toThrow(
        /boundaries|cause|justification/,
      );
    }
    const ok = submit([]);
    expect(() => report(state, { ...ok, review: { ...ok.review, finalCheck: undefined } })).toThrow(
      /finalCheck/,
    );
    expect(() =>
      report(state, {
        ...ok,
        review: { ...ok.review, finalCheck: { evidence: 'still broken', result: 'reject' } },
      }),
    ).toThrow(/contradicts/);
    complete(state, ok);
  });
  it('counts causes across different IDs and recovery without another automatic repair', () => {
    const state = repair();
    complete(state, { ...base, implementation: implementation(['R1', 'R2']) });
    step(state);
    const again = submit(
      [finding('F3', { scenario: 'different path', origin: 'missed' })],
      ['R1', 'R2'],
    );
    again.review.findings[0]!.cause = 'R1';
    complete(state, again);
    step(state);
    expect(runningAttempt(state).input.review?.audit?.recurring).toEqual(['R1']);
    const strategy = {
      summary: 'fix schema',
      slices: [{ title: 'fix', acceptance: 'preserves null' }],
    };
    expect(() => report(state, { ...base, strategy })).toThrow(/strategy.changes/);
    complete(state, {
      ...base,
      strategy: {
        ...strategy,
        changes: [{ cause: 'R1', failed: 'UI', replacement: 'schema', test: 'round trip' }],
      },
    });
    step(state);
    complete(state, { ...base, implementation: implementation(['F3']) });
    step(state);
    const third = submit([finding('F4', { scenario: 'third path', origin: 'regression' })], ['F3']);
    third.review.findings[0]!.cause = 'R1';
    complete(state, third);
    expect(group(state)).toMatchObject({ status: 'needs_human', humanOnly: 'review_cycle' });
    expect(group(state).question).toContain('R1');
  });
  it('round-trips proof and links and rejects unknown policy', () => {
    expect(() => parseConfig(configText.replace('protocol: cases', 'protocol: other'))).toThrow(
      /protocol/,
    );
    const result = implementation(['R1']);
    expect(implementationReportSchema.parse(result)).toEqual(result);
    const review = submit([finding('R3', { relatedTo: 'R1' })]).review;
    expect(reviewReportSchema.parse(review)).toEqual(review);
  });
  it('requires a reproduction matrix and independent family verification on repair', () => {
    const state = repair();
    const impl = implementation(['R1', 'R2']);
    expect(reviewMessage(runningAttempt(state).input.review!)).toContain('proof.matrix');
    expect(() =>
      report(state, {
        ...base,
        implementation: {
          ...impl,
          resolutions: impl.resolutions.map((r) => ({
            ...r,
            proof: { ...proof, matrix: undefined },
          })),
        },
      }),
    ).toThrow(/proof.matrix/);
    complete(state, { ...base, implementation: impl });
    step(state);
    expect(reviewMessage(runningAttempt(state).input.review!)).toContain('review.familyChecks');
    const proofless = submit([], ['R1', 'R2']);
    proofless.review.familyChecks.pop();
    expect(() => report(state, proofless)).toThrow(/familyChecks/);
    complete(state, submit([], ['R1', 'R2']));
  });
  it('rejects absent risks and unknown proof references before accepting a report', () => {
    const state = start();
    expect(() =>
      report(state, { ...base, implementation: { ...implementation(), risks: [] } }),
    ).toThrow(/risks/);
    const second = repair();
    const result = implementation(['R1', 'R2']);
    for (const bad of [
      undefined,
      { ...proof, check: 'unrelated' },
      { ...proof, staticReason: 'both' },
    ]) {
      expect(() =>
        report(second, {
          ...base,
          implementation: {
            ...result,
            resolutions: result.resolutions.map((r) => ({ ...r, proof: bad })),
          },
        }),
      ).toThrow(/proof/);
    }
    expect(() =>
      report(second, {
        ...base,
        implementation: { ...result, risks: [{ ...risks[0]!, expected: 'unknown' }] },
      }),
    ).toThrow(/retain risk/);
  });
  it.each([false, true])('recovers for a repeat despite another closure (linked %s)', (linked) => {
    const state = repair();
    const prior = group(state).attempts.find((a) => a.report?.implementation)!;
    prior.report!.reviewHead = 'a'.repeat(40);
    const current = runningAttempt(state);
    complete(state, { ...base, implementation: implementation(['R1', 'R2']) });
    current.report!.reviewHead = 'b'.repeat(40);
    step(state);
    const assignment = runningAttempt(state).input.review!;
    expect(assignment.diff).toEqual({
      base: prior.report!.reviewHead,
      head: current.report!.reviewHead,
    });
    expect(reviewMessage(assignment)).toContain('git diff');
    expect(reviewMessage(assignment)).toContain('checks[0]');
    expect(assignment.implementation?.resolutions[0]?.proof?.check).toBe('npm run check');
    for (const invalid of [
      finding('R1', { scenario: 'other' }),
      finding('R1', { expected: 'different' }),
      finding('R3', { relatedTo: 'unknown', origin: 'missed' }),
      finding('R3', { origin: 'missed' }),
    ]) {
      expect(() =>
        report(state, submit([invalid], invalid.id === 'R3' ? ['R1', 'R2'] : ['R2'], ['R1', 'R2'])),
      ).toThrow(/immutable|relatedTo|reuse/);
    }
    const outcome = linked
      ? submit(
          [finding('R3', { scenario: 'other', relatedTo: 'R1', origin: 'regression' })],
          ['R1', 'R2'],
        )
      : submit([finding()], ['R2'], ['R1', 'R2']);
    expect(() =>
      report(state, { ...outcome, review: { ...outcome.review, coverage: [] } }),
    ).toThrow(/coverage/);
    complete(state, outcome);
    expect(group(state).pending?.recoveryFor).toBe('review');
    expect(group(state).pending?.feedback).toContain('R1');
  });
  it('accepts verified closures and justified static evidence for a plan without edits', () => {
    const state = start(
      configText
        .replace('protocol: cases', 'protocol: plan')
        .replace('required_checks: [npm run check]', 'required_checks: []'),
    );
    complete(state, { ...base, implementation: { files: [], resolutions: [], checks: [], risks } });
    step(state);
    complete(state, submit([finding()]));
    step(state);
    complete(state, {
      ...base,
      implementation: {
        files: [],
        risks,
        checks: [],
        resolutions: [
          {
            id: 'R1',
            change: 'plan updated',
            tests: 'section 2',
            proof: {
              matrix: reproduction,
              before: 'undefined',
              neighbor: 'remove',
              staticReason: 'document only, see section 2',
            },
          },
        ],
      },
    });
    step(state);
    complete(state, submit([], ['R1']));
    expect(group(state).pending?.stepIndex).toBe(3);
  });
});
