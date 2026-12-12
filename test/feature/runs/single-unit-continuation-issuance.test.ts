import { describe, expect, it } from 'vitest';
import {
  boundedContinuation,
  CONTINUATION_BUDGET,
} from '../../../src/feature/agents/types/review/continuation-message.ts';
import { continuationRenderRevision } from '../../../src/feature/agents/types/index.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { singleUnitScope } from '../../../src/feature/runs/types/index.ts';
import { launchInput } from '../../../src/feature/runs/services/effects/prepare/continuation.ts';
import { workerHistoryPage } from '../../../src/feature/runs/services/history/worker-page.ts';
import { temporaryStorage } from '../storage.ts';
import { atReview, finding, group, review, runningAttempt, step } from './review/helpers.ts';

const secret = new Uint8Array(32).fill(7);

function issued(findingCount = 1) {
  const state = atReview();
  state.run.continuationEnvelope = { version: 1 };
  review(
    state,
    Array.from({ length: findingCount }, (_, i) => finding(`R${i}-${'x'.repeat(40)}`)),
  );
  state.run.singleUnit = {
    v: 1,
    stepId: 'code',
    unitId: 'parser',
    planRevision: 'p7',
    unitRevision: 'u3',
    inputRev: 'i9',
    budgetMs: 10000,
  };
  if (findingCount > 1) {
    const interrupted = group(state).attempts[0]!;
    interrupted.status = 'failed';
    interrupted.report!.handoff = 'committing';
    interrupted.reason = { kind: 'spawn', message: 'Interrupted handoff 🙂'.repeat(4000) };
  }
  step(state);
  const current = group(state);
  const attempt = runningAttempt(state);
  const envelope = launchInput({ state, group: current, attempt }).continuationEnvelope!;
  return { state, current, attempt, envelope };
}

describe('issued single-unit continuation sources', () => {
  it.each([false, true])(
    'retains the post-admission source after elapsed/reload=%s',
    (restored) => {
      const { state, current, attempt, envelope } = issued();
      const rendered = boundedContinuation(envelope);
      const address = rendered.manifest.mandatorySources.find(
        (source) => source.kind === 'cursor',
      )!;
      const cursor = envelope.records[address.index]!.value;
      expect(cursor).toMatchObject({
        currentUnit: 'parser',
        singleUnit: { owner: { attemptSeq: attempt.seq }, spentMs: 0, remainingMs: 10000 },
      });
      // No test-side installation of the launch copy: the scheduler must have saved it already.
      expect(attempt.input.continuationEnvelope!.provenance.cursor).toEqual(cursor);
      transition(
        state,
        {
          kind: 'unit_elapsed',
          scope: singleUnitScope(state, current, attempt)!,
          elapsedMs: 2500,
        },
        4000,
      );
      const store = restored ? temporaryStorage() : undefined;
      try {
        store?.runs.saveRun(state);
        const loaded = store?.runs.loadRun(state.run.id) ?? state;
        const page = workerHistoryPage(
          loaded,
          current.slug,
          {
            token: 'worker',
            source: address.address,
            pageBytes: 16384,
          },
          secret,
        );
        expect(JSON.parse(page.text)).toEqual(cursor);
        expect(page.source.continuation!.renderRevision).toEqual(
          continuationRenderRevision(envelope),
        );
        expect(group(loaded).singleUnit!.spentMs).toBe(2500);
      } finally {
        store?.database.close();
      }
    },
  );

  it('keeps a huge cursor private in metadata and reconstructs its omitted value through bounded pages', () => {
    const { state, current, attempt, envelope } = issued(50);
    const cursorIndex = envelope.records.findIndex((record) => record.kind === 'cursor');
    const expected = JSON.stringify(envelope.records[cursorIndex]!.value);
    expect(envelope.records[cursorIndex]!.value).toMatchObject({
      openFindingIds: expect.any(Array),
      interruptedHandoff: [
        expect.objectContaining({ reason: { kind: 'spawn', message: expect.any(String) } }),
      ],
    });
    expect(Buffer.byteLength(expected)).toBeGreaterThan(CONTINUATION_BUDGET);
    const rendered = boundedContinuation(envelope);
    expect(Buffer.byteLength(JSON.stringify(rendered))).toBeLessThanOrEqual(CONTINUATION_BUDGET);
    expect(rendered.provenance).not.toHaveProperty('cursor');
    expect(rendered.manifest.renderRevision).not.toHaveProperty('cursor');
    const address = rendered.manifest.mandatorySources.find((source) => source.kind === 'cursor')!;
    expect(address.included).toBe(false);
    const store = temporaryStorage();
    try {
      store.runs.saveRun(state);
      const loaded = store.runs.loadRun(state.run.id)!;
      expect(group(loaded).attempts.at(-1)!.input.continuationEnvelope!.records).toEqual([]);
      expect(group(loaded).attempts.at(-1)!.input.continuationEnvelope!.provenance.cursor).toEqual(
        attempt.input.continuationEnvelope!.provenance.cursor,
      );
      let page = workerHistoryPage(
        loaded,
        current.slug,
        {
          token: 'worker',
          source: address.address,
          pageBytes: 4096,
        },
        secret,
      );
      let text = '';
      let pages = 0;
      for (;;) {
        expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(4096);
        expect(page.source.continuation!.renderRevision).not.toHaveProperty('cursor');
        text += page.text;
        expect(++pages).toBeLessThan(500);
        if (page.range.end === page.range.total) break;
        page = workerHistoryPage(
          loaded,
          current.slug,
          {
            token: 'worker',
            cursor: page.nextCursor!,
            pageBytes: 4096,
          },
          secret,
        );
      }
      expect(pages).toBeGreaterThan(1);
      expect(text).toBe(expected);
    } finally {
      store.database.close();
    }
  });
});
