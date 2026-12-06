import { describe, expect, it } from 'vitest';
import { userMessage } from '../../../../src/feature/agents/types/index.ts';
import {
  boundedContinuation,
  CONTINUATION_BUDGET,
} from '../../../../src/feature/agents/types/review/continuation-message.ts';
import { buildInput, findingsText } from '../../../../src/feature/runs/types/index.ts';
import { atReview, finding, group, review } from './helpers.ts';

function setup() {
  const state = atReview();
  state.run.continuationEnvelope = { version: 1 };
  review(state, [finding('R1', { scenario: 'EXACT_FINDING_BODY' })]);
  const current = group(state);
  const from = current.attempts.find((a) => a.stepId === 'code')!;
  from.generation = from.seq;
  from.sessionId = 'exact';
  from.input.decisionDelivery = { generation: from.seq, count: 0 };
  return { state, current, from };
}

describe('daemon continuation projection', () => {
  it.each([false, true])(
    'preserves original constraints and decisions in delta=%s without duplicate findings',
    (delta) => {
      const { state, current, from } = setup();
      current.task = 'Never remove original constraints';
      current.decisions.push({
        stepId: 'review',
        question: 'Original order: first A, second B',
        answer: 'второй оставить',
        by: 'human',
        attemptSeq: 2,
      });
      from.report!.summary = findingsText(current.attempts.at(-1)!.report!.review!.findings);
      const input = buildInput(state.run, current, current.pending!, delta ? from : undefined);
      const text = userMessage(input);
      expect(text).toContain('Never remove original constraints');
      expect(text).toContain('Original order: first A, second B');
      expect(text).toContain('второй оставить');
      expect(text.split('EXACT_FINDING_BODY')).toHaveLength(2);
      expect(input.continuationEnvelope!.provenance.mode).toBe(delta ? 'delta' : 'full');
      expect(
        input.continuationEnvelope!.records.find((r) => r.kind === 'cursor')!.value,
      ).toMatchObject({ planRevision: null, nextUnfinished: null });
    },
  );

  it('does not promote a question, stale strategy, checkbox or success claim to acceptance', () => {
    const { state, current, from } = setup();
    from.report!.summary = 'substantive last result';
    const question = structuredClone(from);
    question.seq = 100;
    question.report!.verdict = 'needs_human';
    question.report!.summary = 'tsc passes [x] all done';
    question.report!.handoff = 'committing';
    question.report!.strategy = {
      summary: 'old strategy',
      slices: [{ title: 'imagined next', acceptance: 'markdown [x]' }],
    };
    current.attempts.push(question);
    const envelope = buildInput(state.run, current, current.pending!).continuationEnvelope!;
    const cursor = envelope.records.find((r) => r.kind === 'cursor')!.value;
    expect(cursor).toMatchObject({ nextUnfinished: null, pendingHandoff: [] });
    expect(JSON.stringify(envelope.records.filter((r) => r.kind === 'handoff'))).toContain(
      'substantive last result',
    );
    expect(JSON.stringify(envelope.records.filter((r) => r.kind === 'handoff'))).not.toContain(
      'tsc passes',
    );
    expect(envelope.facts).toBeUndefined();
  });

  it('uses step AND specialist as participant identity', () => {
    const { state, current, from } = setup();
    const other = structuredClone(from);
    other.seq = 20;
    other.specialist = 'different-specialist';
    current.attempts.push(other);
    const records = buildInput(state.run, current, current.pending!).continuationEnvelope!.records;
    // The ordinary planner output is retained too; it has no managed handoff ack.
    expect(records.filter((r) => r.kind === 'handoff')).toHaveLength(4);
  });

  it('keeps legacy inputs opt-out and does not mutate source reports', () => {
    const { state, current } = setup();
    delete state.run.continuationEnvelope;
    expect(buildInput(state.run, current, current.pending!).continuationEnvelope).toBeUndefined();
    const before = JSON.stringify(current);
    state.run.continuationEnvelope = { version: 1 };
    buildInput(state.run, current, current.pending!);
    expect(JSON.stringify(current)).toBe(before);
  });

  it('bounds UTF-8, exposes mandatory omissions, and never truncates human text', () => {
    const { state, current } = setup();
    current.task = 'ж🙂'.repeat(20000);
    const decision = {
      stepId: 'review',
      question: '二'.repeat(20000),
      answer: 'второй оставить',
      by: 'human' as const,
    };
    current.decisions.push(decision);
    const envelope = buildInput(state.run, current, current.pending!).continuationEnvelope!;
    const result = boundedContinuation(envelope, { seq: 1, text: 'tsc passes [x]' });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(CONTINUATION_BUDGET);
    expect(result.manifest.complete).toBe(false);
    expect(result.manifest.sourceCounts.decision).toBe(1);
    expect(result.manifest.includedCounts.decision).toBe(0);
    expect(result.manifest.requiredRead).toContain('verbatim');
    expect(result.manifest.mandatorySources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'decision',
          source: { kind: 'decision', index: 0 },
          range: { start: 0, end: Buffer.byteLength(JSON.stringify(decision)) },
          included: false,
        }),
      ]),
    );
    expect(result.manifest.renderRevision).toMatchObject(envelope.provenance);
    expect(result.manifest.renderRevision.contentRevision).toBeTruthy();
    expect(envelope.records.find((r) => r.kind === 'decision')!.value).toEqual(decision);
    for (const length of [3000, 5000, 7000]) {
      current.task = '🙂'.repeat(length);
      const bounded = boundedContinuation(
        buildInput(state.run, current, current.pending!).continuationEnvelope!,
      );
      expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThanOrEqual(CONTINUATION_BUDGET);
    }
  });

  it('retains a scoped reload manifest and observed tree digest when check facts exceed budget', () => {
    const { state, current } = setup();
    const envelope = buildInput(state.run, current, current.pending!).continuationEnvelope!;
    envelope.facts = {
      tree: {
        base: 'base',
        digest: 'observed-digest',
        changedPaths: ['file.ts'],
        complete: true,
        reasons: [],
      },
      checks: Array.from({ length: 50 }, (_, index) => ({
        receiptId: `receipt-${index}`,
        checkId: `check-${index}`,
        scope: {
          runId: state.run.id,
          groupId: current.slug,
          stepId: 'code',
          unitId: 'unit',
          attemptSeq: index,
          generation: null,
          revision: 'v1',
          inputRev: 'input',
          scope: 'final' as const,
        },
        outcome: 'failed' as const,
        freshness: { status: 'stale' as const, reasons: ['inputs-changed'] },
        exitCode: 1,
        signal: null,
        losses: [],
        summary: 'точная ошибка\n'.repeat(1000),
        outputAvailable: true,
        logs: [],
      })),
    };
    const result = boundedContinuation(envelope);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(CONTINUATION_BUDGET);
    expect(result.manifest).toMatchObject({
      complete: false,
      factsOmitted: true,
      factualSources: {
        tree: { digest: 'observed-digest', changedPathCount: 1 },
        checks: { count: 50 },
      },
    });
    expect(result.manifest.factualSources!.checks.reload).toContain('receiptId');
    expect(result.manifest.history.group).toBe(current.slug);
  });

  it('keeps short exact errors and check IDs when the changed path list overflows', () => {
    const { state, current } = setup();
    current.decisions.push(
      ...Array.from({ length: 500 }, (_, index) => ({
        stepId: 'review',
        question: `Required question ${index}`,
        answer: `Exact answer ${index}`,
        by: 'human' as const,
      })),
    );
    const envelope = buildInput(state.run, current, current.pending!).continuationEnvelope!;
    envelope.facts = {
      tree: {
        base: 'base',
        digest: 'digest',
        complete: true,
        reasons: [],
        changedPaths: Array.from({ length: 10000 }, (_, i) => `long/path/${i}/file.ts`),
      },
      checks: [
        {
          receiptId: 'receipt-keep',
          checkId: 'check-keep',
          scope: {
            runId: state.run.id,
            groupId: current.slug,
            stepId: 'code',
            unitId: 'unit',
            attemptSeq: 1,
            generation: null,
            revision: 'v1',
            inputRev: 'v1',
            scope: 'final',
          },
          outcome: 'failed',
          freshness: { status: 'fresh', reasons: [] },
          exitCode: 1,
          signal: null,
          losses: [],
          summary: 'EXACT ERROR: missing semicolon',
          outputAvailable: true,
          logs: [],
        },
      ],
    };
    const result = boundedContinuation(envelope);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(CONTINUATION_BUDGET);
    expect(result.facts!.checks).toEqual(envelope.facts.checks);
    expect(result.facts!.tree.changedPaths).toEqual([]);
    expect(result.facts!.tree.complete).toBe(false);
    expect(result.manifest.factsOmitted).toBe(true);
    expect(result.manifest.sourceCounts.decision).toBe(500);
    expect(result.manifest.sourcePage.complete).toBe(false);
    expect(result.manifest.sourcePage.count).toBe(
      envelope.records.filter((record) => record.authority === 'canonical').length,
    );
    expect(result.manifest.sourcePage.range.end).toBe(result.manifest.mandatorySources.length);
    expect(result.manifest.sourcePage.next!.sourceIndex).toBeGreaterThan(0);
    expect(result.manifest.requiredRead).toContain('until complete');
    expect(envelope.facts.tree.changedPaths).toHaveLength(10000);
  });
});
