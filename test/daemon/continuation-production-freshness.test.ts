import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ContinuationFacts } from '../../src/feature/agents/types/index.ts';
import { worktreePath } from '../../src/feature/runs/services/effects/worktrees.ts';
import { copyTemplateRepo } from '../fixtures/template-repo.ts';
import { harness, until, type Harness } from './harness.ts';
import {
  heldImplementation,
  managedConfig,
  worker,
  value,
  type Worker,
} from './managed-checks-helpers.ts';

const config = managedConfig
  .replace('    feature:\n', '    feature:\n      continuation_envelope: { version: 1 }\n')
  .replaceAll('npm run check', 'aip-module-syntax --parse module.mjs')
  .replace('[npm, run, check]', '[aip-module-syntax, --parse, module.mjs]');

function launchFacts(h: Harness): ContinuationFacts {
  const calls = readFileSync(join(h.fakeState, 'calls.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { step: string; prompt: string; message: string });
  const call = calls.filter((one) => one.step === 'code').at(-1)!;
  const line = `${call.prompt}\n${call.message}`
    .split('\n')
    .find((line) => line.startsWith('{"version":1,"provenance":'))!;
  return (JSON.parse(line) as { facts: ContinuationFacts }).facts;
}

describe('durable continuation freshness through the actual production backend', () => {
  it.each([false, true])(
    'marks edited parser inputs stale after timeout (restart=%s)',
    async (restart) => {
      // Neither execution nor inputs is injected: the real parser and application wiring are exercised.
      const h = await harness(config);
      let client: Worker | undefined;
      try {
        const repository = join(h.repo, '..', 'syntax-repo');
        copyTemplateRepo(repository, config, { 'module.mjs': 'export const answer = 42;\n' });
        h.repo = repository;
        const { state, group, attempt, token } = await heldImplementation(h);
        client = await worker(h, token);
        const { receiptId } = value<{ receiptId: string }>(
          await client.call('request', { checkId: 'gate' }),
        );
        await until(
          'production syntax receipt',
          () => state.verificationReceipts?.[0]?.status === 'passed',
        );
        // The last edit survives SIGTERM even though no model checkpoint or report follows it.
        writeFileSync(
          join(worktreePath(state, group), 'module.mjs'),
          'export const answer = 43;\n',
        );
        const engine = h.running.application.services.runs.engine;
        await engine.serial(() =>
          engine.apply(state, { kind: 'timed_out', group: group.slug, seq: attempt.seq }),
        );
        await until(
          'physical timeout cleanup',
          () =>
            !attempt.awaitingExit &&
            !h.running.application.services.runs.effects
              .agentRoots()
              .some((root) => root.run === state.run.id),
        );
        if (restart) await h.restart();
        h.script({ code: [{}, { waitFor: h.gate('continued'), noReport: true }] });
        await h.call('retry', { runId: state.run.id, group: group.slug });
        await until('continuation launch', () => {
          const facts = launchFacts(h);
          return facts.checks.some((check) => check.receiptId === receiptId);
        });
        expect(launchFacts(h).checks[0]).toMatchObject({
          receiptId,
          outcome: 'passed',
          freshness: { status: 'stale', reasons: ['inputs-changed'] },
        });
        const reopened = h.running.application.services.runs.states.get(state.run.id);
        expect(reopened.verificationReceipts).toHaveLength(1);
        expect(reopened.verificationReceipts![0]!.id).toBe(receiptId);
      } finally {
        await client?.close();
        await h.close();
      }
    },
    30_000,
  );
});
