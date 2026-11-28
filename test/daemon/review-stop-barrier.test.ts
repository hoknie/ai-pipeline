import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { alive, run, start, until } from './control-harness.ts';
import { settle } from './harness.ts';

const CONFIG = `swarm:
  max: 3
  specialists:
    coder: { name: Coder, runtime: codex }
    reviewer: { name: Reviewer, runtime: codex, permissions: read }
  pipelines:
    feature:
      steps:
        - { id: code, specialist: coder }
        - id: review
          specialist: reviewer
          on_reject: { goto: code, max_rounds: 3, review: {} }
      variants:
        changed:
          steps:
            code: { additional_prompt: Preserve the revised scope }
`;

it.each(['variant', 'cancel'] as const)(
  'waits for a managed CLI delayed SIGTERM exit before %s replacement',
  async (change) => {
    const h = await start(CONFIG);
    const termination = h.gate('termination');
    h.script({
      code: [
        { waitFor: h.gate('never-report'), terminateWaitFor: termination },
        { implementation: { files: [], resolutions: [], checks: [] } },
      ],
      review: [{ review: { findings: [], resolved: [] } }],
    });
    const id = await run(h);
    const calls = () =>
      readFileSync(join(h.fakeState, 'calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { pid: number; workerToken: string; home: string });
    await until('first CLI ready', () => existsSync(join(h.fakeState, 'count-g1-code')));
    const old = calls()[0]!;
    try {
      if (change === 'variant') await h.call('run_variant', { runId: id, variant: 'changed' });
      else {
        await h.call('cancel', { runId: id, group: 'g1' });
        await h.call('retry', { runId: id, group: 'g1' });
      }
      await until('SIGTERM acknowledged', () => existsSync(`${termination}.signalled`));
      await settle(h);
      expect(alive(old.pid)).toBe(true);
      expect(calls()).toHaveLength(1);
      expect(existsSync(old.home)).toBe(true);
      await expect(
        h.call('report', { token: old.workerToken, verdict: 'done', summary: 'Late report' }),
      ).rejects.toThrow();
    } finally {
      h.open('termination');
    }
    await h.waitFor(id, (view) => view.finished);
    expect(alive(old.pid)).toBe(false);
    expect(calls()).toHaveLength(3);
    expect(calls()[1]!.workerToken).not.toBe(old.workerToken);
  },
);
