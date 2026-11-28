import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as policy from '../../src/feature/agents/clients/policy/index.ts';
import { start, run } from './control-harness.ts';

afterEach(() => vi.restoreAllMocks());

describe('managed-only post-exit history checkpoints', () => {
  it.each([false, true])(
    'fingerprints private Codex history only for managed=%s',
    async (managed) => {
      const fingerprint = vi.spyOn(policy, 'sessionHistoryFingerprint');
      const h = await start(`swarm:
  specialists:
    coder: { name: Coder, runtime: codex }
    reviewer: { name: Reviewer }
  pipelines:
    feature:
      steps:
        - { id: code, specialist: coder }
${managed ? '        - { id: review, specialist: reviewer, on_reject: { goto: code, max_rounds: 3, review: { stagnant_rounds: 3 } } }' : ''}
`);
      // A question retains the private directory so the checkpoint can be inspected after exit.
      h.script({ code: [{ verdict: 'needs_human', feedback: 'Continue?' }] });
      const id = await run(h);
      await h.waitFor(id, (view) => view.groups[0]?.status === 'needs_human');
      const call = JSON.parse(readFileSync(join(h.fakeState, 'calls.jsonl'), 'utf8').trim());
      expect(call.sessionId).toBeTruthy();
      expect(existsSync(call.historyFile)).toBe(true);
      expect(fingerprint).toHaveBeenCalledTimes(managed ? 1 : 0);
      expect(existsSync(join(dirname(call.home), '.aip-history-checkpoint'))).toBe(managed);
    },
  );
});
