import { describe, expect, it } from 'vitest';
import { boundedContinuation } from '../../../../src/feature/agents/types/review/continuation-message.ts';
import { workerHistoryPage } from '../../../../src/feature/runs/services/history/worker-page.ts';
import { buildInput } from '../../../../src/feature/runs/types/index.ts';
import { continuationForAttempt } from '../../../../src/feature/runs/types/continuation/delivery.ts';
import { workerHistoryRecords } from '../../../../src/feature/runs/types/history/worker-page.ts';
import { continuationContentRevision } from '../../../../src/feature/agents/types/index.ts';
import { atReview, finding, group, review } from './helpers.ts';

describe('addressed continuation reload', () => {
  it('enters a long decision directly without replaying earlier rounds and rejects changed sources', () => {
    const state = atReview();
    state.run.continuationEnvelope = { version: 1 };
    review(state, [finding('R1')]);
    const current = group(state);
    current.decisions.push({
      stepId: 'review',
      question: 'Historical ordered list🙂'.repeat(3000),
      answer: 'keep second',
      by: 'human',
    });
    const attempt = structuredClone(current.attempts[0]!);
    attempt.seq = 100;
    attempt.input = buildInput(state.run, current, current.pending!);
    attempt.input.continuationEnvelope!.records = [];
    current.attempts.push(attempt);
    const envelope = continuationForAttempt(state, current, attempt)!;
    const manifest = boundedContinuation(envelope).manifest;
    const source = manifest.mandatorySources.find((entry) => entry.kind === 'decision')!;
    expect(source.included).toBe(false);
    const secret = new Uint8Array(32).fill(9);
    let page = workerHistoryPage(
      state,
      current.slug,
      { token: 'token', pageBytes: 2048, source: source.address },
      secret,
    );
    expect(page.source.kind).toBe('continuation');
    expect(page.source.index).toBe(source.index);
    expect(page.range.start).toBe(0);
    let text = page.text;
    while (page.range.end < page.range.total) {
      page = workerHistoryPage(
        state,
        current.slug,
        { token: 'token', pageBytes: 2048, cursor: page.nextCursor! },
        secret,
      );
      text += page.text;
    }
    expect(JSON.parse(text)).toEqual(envelope.records[source.index]!.value);
    current.decisions[0]!.answer = 'changed answer';
    expect(() =>
      workerHistoryPage(state, current.slug, { token: 'token', source: source.address }, secret),
    ).toThrow('revision unavailable');
  });

  it('marks a removed historical path observation as reconstructable only with an identical digest', () => {
    const state = atReview();
    state.run.continuationEnvelope = { version: 1 };
    review(state, [finding('R1')]);
    const current = group(state);
    const envelope = buildInput(state.run, current, current.pending!).continuationEnvelope!;
    envelope.facts = {
      tree: {
        base: 'base',
        digest: 'observed-digest',
        changedPaths: Array.from({ length: 10000 }, (_, i) => `file-${i}`),
        complete: true,
        reasons: [],
      },
      checks: [],
    };
    const result = boundedContinuation(envelope);
    expect(result.manifest.factsOmitted).toBe(true);
    expect(result.facts!.tree.changedPaths).toEqual([]);
    expect(result.manifest.factualSources!.tree).toMatchObject({
      digest: 'observed-digest',
      changedPathCount: 10000,
    });
    expect(result.manifest.factualSources!.tree.reload).toContain('prior paths are unavailable');
    expect(result.manifest.factualSources!.tree.reload).toContain('Only an identical digest');
  });
  it('detects a same-length canonical mutation before the first history read', () => {
    const state = atReview();
    state.run.continuationEnvelope = { version: 1 };
    review(state, [finding('R1')]);
    const current = group(state);
    current.task = 'Original constraint A'.repeat(2000);
    const attempt = structuredClone(current.attempts[0]!);
    attempt.seq = 100;
    attempt.input = buildInput(state.run, current, current.pending!);
    attempt.input.continuationEnvelope!.records = [];
    current.attempts.push(attempt);
    const original = continuationForAttempt(state, current, attempt)!;
    const manifest = boundedContinuation(original).manifest;
    expect(manifest.mandatorySources.some((source) => !source.included)).toBe(true);
    current.task = current.task.replaceAll('constraint A', 'constraint B');
    const changed = continuationForAttempt(state, current, attempt)!;
    expect(Buffer.byteLength(JSON.stringify(changed.records))).toBe(
      Buffer.byteLength(JSON.stringify(original.records)),
    );
    const records = workerHistoryRecords(state, current.slug).filter(
      (record) => record.kind === 'continuation' && record.seq === attempt.seq,
    );
    for (const record of records) {
      expect(record.continuation!.renderRevision).toMatchObject(original.provenance);
      expect(record.continuation!.renderRevision.contentRevision).not.toBe(
        manifest.renderRevision.contentRevision,
      );
    }
    const address = manifest.mandatorySources.find(
      (source) => source.kind === 'requirements' && source.source.scope === 'group',
    )!;
    const reloaded = records.find((record) => record.index === address.index)!;
    expect(reloaded.continuation!.contentRevision).not.toBe(address.contentRevision);
    expect(reloaded.continuation!.contentRevision).toBe(
      continuationContentRevision(JSON.parse(reloaded.text)),
    );
    expect(manifest.requiredRead).toContain('renderRevision');
  });

  it('exposes every canonical source when the inline address page overflows', () => {
    const state = atReview();
    state.run.continuationEnvelope = { version: 1 };
    review(state, [finding('R1')]);
    const current = group(state);
    current.decisions.push(
      ...Array.from({ length: 500 }, (_, index) => ({
        stepId: 'review',
        question: `Question ${index}`,
        answer: `Answer ${index}`,
        by: 'human' as const,
      })),
    );
    const attempt = structuredClone(current.attempts[0]!);
    attempt.seq = 100;
    attempt.input = buildInput(state.run, current, current.pending!);
    attempt.input.continuationEnvelope!.records = [];
    current.attempts.push(attempt);
    const envelope = continuationForAttempt(state, current, attempt)!;
    const result = boundedContinuation(envelope);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(32768);
    expect(result.manifest.sourcePage.complete).toBe(false);
    const records = workerHistoryRecords(state, current.slug).filter(
      (record) =>
        record.kind === 'continuation' &&
        record.seq === attempt.seq &&
        record.continuation!.kind === 'decision',
    );
    expect(records).toHaveLength(500);
    expect(records.map((record) => JSON.parse(record.text).answer)).toEqual(
      current.decisions.map((decision) => decision.answer),
    );
    for (const record of records) {
      expect(record.continuation!.renderRevision).toEqual(result.manifest.renderRevision);
      expect(record.index).toBeGreaterThanOrEqual(0);
    }
  });

  it('pages exact canonical requirements and decisions from an empty-prompt delta', () => {
    const state = atReview();
    state.run.continuationEnvelope = { version: 1 };
    review(state, [finding('R1')]);
    const current = group(state);
    const from = current.attempts.find((attempt) => attempt.stepId === 'code')!;
    from.generation = from.seq;
    from.sessionId = 'session';
    from.input.decisionDelivery = { generation: from.seq, count: 0 };
    current.task = 'EXACT🙂 original requirement\n'.repeat(700);
    current.decisions.push({
      stepId: 'review',
      question: '二🙂 original order\n'.repeat(700),
      answer: 'keep the second',
      by: 'human',
      attemptSeq: 2,
    });
    const input = buildInput(state.run, current, current.pending!, from);
    expect(input.prompt).toBe('');
    const attempt = structuredClone(from);
    attempt.seq = 100;
    attempt.input = input;
    current.attempts.push(attempt);
    // Persistence keeps only the small render cursor, never a second transcript.
    attempt.input.continuationEnvelope = { ...input.continuationEnvelope!, records: [] };
    const envelope = continuationForAttempt(state, current, attempt)!;
    const manifest = boundedContinuation(envelope).manifest;
    expect(manifest.mandatorySources.some((source) => !source.included)).toBe(true);
    const before = JSON.stringify(state);
    const collected = new Map<number, string>();
    let cursor: string | undefined;
    const secret = new Uint8Array(32).fill(7);
    do {
      const page = workerHistoryPage(
        state,
        current.slug,
        {
          token: 'scoped-token',
          pageBytes: 2048,
          cursor,
        },
        secret,
      );
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(2048);
      if (
        page.source.continuation?.renderRevision.afterSeq === envelope.provenance.afterSeq &&
        page.source.seq === 100
      ) {
        expect(page.source.continuation.renderRevision).toEqual(manifest.renderRevision);
        const index = page.source.index;
        const address = manifest.mandatorySources.find((source) => source.index === index);
        if (address) expect(page.source.continuation.contentRevision).toBe(address.contentRevision);
        const prior = collected.get(index) ?? '';
        expect(Buffer.byteLength(prior)).toBe(page.range.start);
        collected.set(index, prior + page.text);
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    for (const address of manifest.mandatorySources) {
      const text = collected.get(address.index)!;
      expect(Buffer.byteLength(text)).toBe(address.range.end);
      expect(JSON.parse(text)).toEqual(envelope.records[address.index]!.value);
    }
    expect(JSON.stringify(state)).toBe(before);
  });
});
