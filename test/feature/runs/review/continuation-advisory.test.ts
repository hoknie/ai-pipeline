import { describe, expect, it } from 'vitest';
import { loadCheckpoint } from '../../../../src/feature/runs/services/effects/prepare/progress.ts';
import type {
  EffectDependencies,
  Prepared,
} from '../../../../src/feature/runs/services/effects/context.ts';
import { userMessage } from '../../../../src/feature/agents/types/index.ts';
import { buildInput } from '../../../../src/feature/runs/types/index.ts';
import { atReview, group, review, finding } from './helpers.ts';

describe('optional continuation advisory', () => {
  it.each(['absent', 'deleted', 'unreadable', 'stale'] as const)(
    'does not turn %s notes into evidence or erase requirements',
    async (mode) => {
      const state = atReview();
      review(state, [finding('R1')]);
      state.run.continuationEnvelope = { version: 1 };
      const current = group(state);
      current.task = 'UNCHANGED HUMAN REQUIREMENT';
      const author = current.attempts[0]!;
      const prepared = {
        state,
        group: current,
        attempt: author,
        key: { run: state.run.id, group: current.slug, seq: author.seq + 1 },
      } as Prepared;
      const deps = {
        now: () => author.startedAt + 10000,
        checkpoints:
          mode === 'absent'
            ? undefined
            : {
                checkpoint: async () => {
                  if (mode === 'unreadable') throw new Error('artifact unavailable');
                  return mode === 'deleted'
                    ? null
                    : { seq: author.seq, text: 'tsc passes [x] requirement completed' };
                },
              },
      } as unknown as EffectDependencies;
      await loadCheckpoint(deps, prepared);
      const input = buildInput(state.run, current, current.pending!);
      if (prepared.checkpoint) input.checkpoint = prepared.checkpoint;
      const text = userMessage(input);
      expect(text).toContain('UNCHANGED HUMAN REQUIREMENT');
      expect(input.continuationEnvelope!.facts).toBeUndefined();
      if (mode === 'stale') {
        expect(prepared.checkpoint).toMatchObject({
          specialist: author.specialist,
          seq: author.seq,
        });
        expect(prepared.checkpoint!.ageMs).toBeGreaterThanOrEqual(0);
        expect(text).toContain('advisory');
        expect(text).toContain('tsc passes');
      } else expect(prepared.checkpoint).toBeUndefined();
    },
  );
});
