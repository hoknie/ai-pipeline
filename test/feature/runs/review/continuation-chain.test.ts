import { describe, expect, it } from 'vitest';
import { userMessage } from '../../../../src/feature/agents/types/index.ts';
import { boundedContinuation } from '../../../../src/feature/agents/types/review/continuation-message.ts';
import { launchInput } from '../../../../src/feature/runs/services/effects/prepare/continuation.ts';
import { workerHistoryPage } from '../../../../src/feature/runs/services/history/worker-page.ts';
import { buildInput } from '../../../../src/feature/runs/types/index.ts';
import { temporaryStorage } from '../../storage.ts';
import { atReview, finding, group, review } from './helpers.ts';

describe('historical instruction continuation chain', () => {
  it('delivers and pages the original prompt through two saved deltas without borrowing another source', () => {
    const state = atReview();
    state.run.continuationEnvelope = { version: 1 };
    review(state, [finding('R1')]);
    const current = group(state);
    const full = current.attempts.find((a) => a.stepId === 'code')!;
    full.generation = full.seq;
    full.sessionId = 'session';
    full.input.prompt = 'EXACT FULL INSTRUCTIONS🙂\n'.repeat(2000);
    full.input.decisionDelivery = { generation: full.generation, count: 0 };
    for (let seq = 100; seq <= 101; seq++) {
      const parent = seq === 100 ? full : current.attempts.at(-1)!;
      const delta = structuredClone(parent);
      delta.seq = seq;
      delta.resumeSession = 'session';
      delta.input = buildInput(state.run, current, current.pending!, parent);
      expect(delta.input.prompt).toBe('');
      expect(delta.input.continuation?.afterSeq).toBe(parent.seq);
      delta.input.decisionDelivery = { generation: full.generation, count: 0 };
      current.attempts.push(delta);
    }
    const store = temporaryStorage();
    try {
      store.runs.saveRun(state);
      const restored = store.runs.loadRun(state.run.id)!;
      const restoredGroup = group(restored);
      const attempt = restoredGroup.attempts.at(-1)!;
      // Launch and worker reads both reconstruct from the same persisted chain.
      const input = launchInput({ state: restored, group: restoredGroup, attempt });
      const envelope = input.continuationEnvelope!;
      const instructions = envelope.records.find((r) => r.source.scope === 'instructions')!;
      expect(instructions.value).toBe(full.input.prompt);
      expect(userMessage(input)).not.toContain('Historical instructions unavailable');
      const source = boundedContinuation(envelope).manifest.mandatorySources.find(
        (s) => s.source.scope === 'instructions',
      )!;
      expect(source.included).toBe(false);
      const secret = new Uint8Array(32).fill(8);
      let page = workerHistoryPage(
        restored,
        restoredGroup.slug,
        { token: 'token', source: source.address, pageBytes: 4096 },
        secret,
      );
      let text = page.text;
      while (page.range.end < page.range.total) {
        page = workerHistoryPage(
          restored,
          restoredGroup.slug,
          { token: 'token', cursor: page.nextCursor!, pageBytes: 4096 },
          secret,
        );
        text += page.text;
      }
      expect(JSON.parse(text)).toBe(full.input.prompt);
      const middle = restoredGroup.attempts.find((a) => a.seq === 100)!;
      middle.input.continuation!.afterSeq = attempt.seq;
      expect(
        JSON.stringify(launchInput({ state: restored, group: restoredGroup, attempt })),
      ).toContain('Historical instructions unavailable');
      middle.input.continuation!.afterSeq = full.seq;
      middle.input.continuation!.generation = full.generation! + 1;
      expect(
        JSON.stringify(launchInput({ state: restored, group: restoredGroup, attempt })),
      ).toContain('Historical instructions unavailable');
    } finally {
      store.database.close();
    }
  });
});
