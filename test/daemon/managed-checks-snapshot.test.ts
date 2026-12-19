import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { writeConfigDirectory } from '../fixtures/config.ts';
import { CONFIG } from '../feature/runs/review/helpers.ts';
import { harness, startRun, until } from './harness.ts';
import { managedConfig } from './managed-checks-helpers.ts';

it.each([false, true])(
  'retains the creation catalog with optedIn=%s across restart and refresh-config',
  async (optedIn) => {
    const h = await harness(optedIn ? managedConfig : CONFIG);
    try {
      const args = { repository: h.repo, pipeline: 'feature', task: 'Frozen catalog' };
      h.script({
        code: [
          { noReport: true, exitCode: 1 },
          { noReport: true, waitFor: h.gate('retry') },
        ],
      });
      const { runId } = await startRun(h, args);
      await h.waitFor(runId, (view) => view.groups[0]?.status === 'failed');
      const state = () => h.running.application.services.runs.states.get(runId);
      const frozen = structuredClone(state().run.verificationPolicy);
      if (optedIn) {
        expect(frozen).toMatchObject({
          v: 1,
          pipelines: {
            feature: {
              review: {
                requiredChecks: ['npm run check'],
                policy: { v: 1, revision: 'catalog-1' },
              },
            },
          },
        });
      } else expect(frozen).toBeNull();
      await h.restart();
      expect(state().run.verificationPolicy).toEqual(frozen);
      const replacement = managedConfig
        .replace('revision: catalog-1', 'revision: catalog-2')
        .replace(
          'model: anthropic/sonnet, allow_commands:',
          'model: anthropic/opus, allow_commands:',
        );
      writeConfigDirectory(h.repo, replacement);
      const group = state().groups[0]!;
      const before = group.attempts.length;
      await h.call('retry', { runId, group: group.slug, refreshConfig: true });
      await until('refreshed code attempt', () => group.attempts.length > before);
      expect(group.warnings).toContainEqual(expect.stringMatching(/^config refreshed:.*opus/));
      expect(state().run.verificationPolicy).toEqual(frozen);
      const assignment = group.attempts.at(-1)!.input.review;
      expect(assignment?.role).toBe('implementation');
      expect(assignment?.requiredChecks).toEqual(['npm run check']);
      expect(assignment?.verification?.revision).toBe(optedIn ? 'catalog-1' : undefined);

      await h.call('queue_settings', { repository: h.repo, parallel: 2 });
      h.script({ plan: [{ noReport: true, waitFor: h.gate('new-snapshot') }] });
      const next = await startRun(h, { ...args, task: 'New effective catalog' });
      expect(
        h.running.application.services.runs.states.get(next.runId).run.verificationPolicy,
      ).toMatchObject({
        pipelines: { feature: { review: { policy: { revision: 'catalog-2' } } } },
      });
    } finally {
      await h.close();
    }
  },
  30_000,
);

it('refuses an unknown verification catalog version before run or queue mutation', async () => {
  const h = await harness(managedConfig);
  try {
    const args = { repository: h.repo, pipeline: 'feature', task: 'Invalid catalog' };
    const refs = () =>
      execFileSync('git', ['for-each-ref', 'refs/aip/'], { cwd: h.repo, encoding: 'utf8' });
    const beforeRefs = refs();
    const states = h.running.application.services.runs.states;
    const beforeRuns = states.all().length;
    writeConfigDirectory(
      h.repo,
      managedConfig.replace('verification: { v: 1', 'verification: { v: 2'),
    );
    // Invalid project config also changes derived queue presentation (e.g. delivery mode).
    // Measure the rejected requests against the already-invalid config, not the previous view.
    const beforeQueue = await h.call('queue', { repository: h.repo });
    expect(beforeQueue).toMatchObject({ items: [], runs: [] });
    for (const method of ['run', 'queue_add'] as const) {
      await expect(h.call(method, args)).rejects.toThrow(/verification\.v.*expected 1/);
      expect(await h.call('queue', { repository: h.repo })).toEqual(beforeQueue);
      expect(states.all()).toHaveLength(beforeRuns);
      expect(refs()).toBe(beforeRefs);
    }
  } finally {
    await h.close();
  }
}, 30_000);
