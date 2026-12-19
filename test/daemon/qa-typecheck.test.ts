import { expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { CODE_ONLY_CONFIG, startRun, until } from './harness.ts';
import { start } from './queue-harness.ts';
import { agentCalls } from './implementation-continuation-helpers.ts';

it.each([0, 1, 2])(
  'checks types before starting QA on the actual worktree (exit %i)',
  async (code) => {
    const config =
      CODE_ONLY_CONFIG.replace(
        'reviewer: { name: Reviewer, permissions: read }',
        "qa: { name: Tester, permissions: edit, allow_commands: ['npm run typecheck'] }",
      ) + '        - { id: accept, specialist: qa }\n';
    const h = await start(config);
    const script =
      code === 2
        ? `touch "${h.gate('checking')}"; sleep 8`
        : 'node -e "process.exit(' + code + ')"';
    h.script({
      code: [{ write: { 'package.json': JSON.stringify({ scripts: { typecheck: script } }) } }],
      accept: [{ summary: 'accepted' }],
    });
    const { runId } = await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      task: 'QA typecheck',
    });
    if (code === 2) {
      await until('QA gate started', () => existsSync(h.gate('checking')));
      await h.call('cancel', { runId });
      await h.waitFor(runId, (v) => v.groups[0]?.status === 'cancelled');
      expect(agentCalls(h).some((c) => c.step === 'accept')).toBe(false);
      return;
    }
    const view = await h.waitFor(runId, (v) => v.finished || v.groups[0]?.status === 'failed');
    const attempt = h.running.application.services.runs.states
      .get(runId)
      .groups[0]!.attempts.at(-1)!;
    expect(attempt.stepId).toBe('accept');
    expect(agentCalls(h).filter((c) => c.step === 'accept')).toHaveLength(code ? 0 : 1);
    if (code)
      expect(attempt.reason).toMatchObject({
        kind: 'spawn',
        message: expect.stringContaining('npm run typecheck failed'),
      });
    else expect(view.state).toBe('finished');
  },
  30000,
);
