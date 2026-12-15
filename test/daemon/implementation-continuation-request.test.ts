import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import type {
  ImplementationContinuation,
  SingleUnitDescriptor,
} from '../../src/feature/runs/types/index.ts';
import { CONFIG } from '../feature/runs/review/helpers.ts';
import { harness, startRun } from './harness.ts';

const singleUnit: SingleUnitDescriptor = {
  v: 1,
  stepId: 'code',
  unitId: 'parser',
  planRevision: 'p7',
  unitRevision: 'u3',
  inputRev: 'i9',
  budgetMs: 5000,
};
const implementationContinuation: ImplementationContinuation = {
  v: 1,
  automatic: true,
  attemptTimeoutMs: 2000,
  maxContinuations: 1,
  minAttemptMs: 1000,
  unitWallMs: 20000,
  unitTokens: 10000,
  stepWallMs: 30000,
  stepAgentMs: 8000,
  stepTokens: 20000,
};
const enabled = CONFIG.replace(
  '    feature:\n',
  '    feature:\n      continuation_envelope: { version: 1 }\n',
);

describe('authenticated run implementation continuation creation', () => {
  it.each([
    { name: 'missing P.3', text: CONFIG, assignment: singleUnit, skip: [] },
    { name: 'missing assignment', text: enabled, assignment: undefined, skip: [] },
    {
      name: 'skipped implementation',
      text: enabled,
      assignment: singleUnit,
      skip: ['code', 'review'],
    },
    { name: 'unmanaged implementation', text: enabled, assignment: singleUnit, skip: ['review'] },
  ])(
    'refuses $name before enqueue or refs',
    async ({ text, assignment, skip }) => {
      const h = await harness(text);
      try {
        const queue = await h.call('queue', { repository: h.repo });
        const refs = () =>
          execFileSync('git', ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/aip/'], {
            cwd: h.repo,
            encoding: 'utf8',
          });
        const beforeRefs = refs();
        await expect(
          h.call('run', {
            repository: h.repo,
            pipeline: 'feature',
            task: 'Invalid continuation',
            singleUnit: assignment,
            implementationContinuation,
            skip,
          }),
        ).rejects.toThrow(/implementationContinuation|singleUnit|skip/);
        expect(await h.call('queue', { repository: h.repo })).toEqual(queue);
        expect(refs()).toBe(beforeRefs);
      } finally {
        await h.close();
      }
    },
    30_000,
  );

  it.each([true, false])(
    'freezes the explicit policy=%s; a probe never inherits it',
    async (optIn) => {
      const h = await harness(enabled);
      try {
        h.script({ plan: [{ waitFor: h.gate('hold') }] });
        const created = await startRun(h, {
          repository: h.repo,
          pipeline: 'feature',
          task: 'Parser continuation contract',
          singleUnit,
          ...(optIn ? { implementationContinuation } : {}),
        });
        const services = h.running.application.services;
        const state = services.runs.states.get(created.runId);
        expect(state.run.implementationContinuation).toEqual(
          optIn ? implementationContinuation : null,
        );
        expect(services.runs.states.lookup(created.runId)!.run.singleUnit).toEqual(singleUnit);
        const probe = await services.runs.requests.probe(created.runId);
        expect(services.runs.states.get(probe.runId).run.implementationContinuation).toBeNull();
        expect(services.runs.states.get(probe.runId).run.singleUnit).toBeNull();
        await h.restart();
        expect(
          h.running.application.services.runs.states.get(created.runId).run
            .implementationContinuation,
        ).toEqual(optIn ? implementationContinuation : null);
      } finally {
        await h.close();
      }
    },
    30_000,
  );

  it('revalidates missing P.3 before direct creation writes refs', async () => {
    const h = await harness(CONFIG);
    try {
      const refs = () =>
        execFileSync('git', ['for-each-ref', 'refs/aip/'], { cwd: h.repo, encoding: 'utf8' });
      const before = refs();
      await expect(
        h.running.application.services.runs.requests.create(
          {
            repository: h.repo,
            pipeline: 'feature',
            task: 'Changed queued configuration',
            singleUnit,
            implementationContinuation,
          },
          [],
          { id: 'waiting', number: 1 },
        ),
      ).rejects.toThrow(/implementationContinuation.continuationEnvelope/);
      expect(refs()).toBe(before);
    } finally {
      await h.close();
    }
  }, 30_000);
});
