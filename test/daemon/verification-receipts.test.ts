import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { VerificationInputsProvider } from '../../src/feature/runs/services/index.ts';
import type { VerificationInputOptions } from '../../src/feature/runs/services/effects/verification-inputs/index.ts';
import { worktreePath } from '../../src/feature/runs/services/effects/worktrees.ts';
import { verificationLogScope } from '../../src/feature/runs/services/verification/context.ts';
import type { Group, RunState } from '../../src/feature/runs/types/index.ts';
import { CONFIG } from '../feature/runs/review/helpers.ts';
import { harness, startRun, until, type Harness } from './harness.ts';

const optedConfig = CONFIG.replace(
  'required_checks: [npm run check]',
  'required_checks: [npm run check], verification: { v: 1, revision: catalog-1, checks: [{ id: gate, command: npm run check, scope: final, source: fixture, revision: v1, argv: [npm, run, check], cwd: . }] }',
);
const textImplementation = {
  files: ['lib.ts'],
  resolutions: [],
  checks: [{ command: 'npm run check', result: 'passed' as const, evidence: 'all tests passed' }],
};

function inputOptions(h: Harness, state: RunState, group: Group): VerificationInputOptions {
  return {
    worktree: worktreePath(state, group),
    argv: ['npm', 'run', 'check'],
    cwd: '.',
    invocationApproved: true,
    environment: {},
    configuration: {},
    checkCatalogRevision: 'catalog-1',
    planRevision: 'overridden-by-frozen-assignment',
    toolchain: {
      schemaVersion: 1,
      resolvedExecutable: h.environment.AIP_OPENCODE_BIN!,
      version: 'fake opencode 0.0.0',
      digest: 'fixture-toolchain-v1',
    },
    dependenciesComplete: true,
    externalInputs: {},
    provenIgnoredOutputs: [],
    isolation: 'exclusive',
    key: { version: 'fixture-daemon-key-1', bytes: new Uint8Array(32).fill(42) },
  };
}

function fakeCalls(h: Harness): { step: string; workerToken: string }[] {
  const path = join(h.fakeState, 'calls.jsonl');
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : [];
}

async function heldImplementation(h: Harness) {
  h.script({ plan: [{}], code: [{ waitFor: h.gate('implementation'), noReport: true }] });
  const created = await startRun(h, {
    repository: h.repo,
    pipeline: 'feature',
    task: 'Verification fixture',
  });
  await until('gated fake implementation', () => fakeCalls(h).some((call) => call.step === 'code'));
  const state = h.running.application.services.runs.states.get(created.runId);
  const group = state.groups[0]!;
  const attempt = group.attempts.at(-1)!;
  expect(attempt.stepId).toBe('code');
  expect(attempt.status).toBe('running');
  return {
    state,
    group,
    attempt,
    token: fakeCalls(h).find((call) => call.step === 'code')!.workerToken,
  };
}

describe('verification receipts through a restarted daemon and gated fake agents', () => {
  it.each(['fresh', 'post-check-edit'] as const)(
    'preserves observed history and %s report decisions',
    async (mode) => {
      let h: Harness;
      let held = false;
      const events: string[] = [];
      const provider: VerificationInputsProvider = {
        async acquire(state, group) {
          expect(held).toBe(false);
          held = true;
          events.push('acquire');
          // The fake has reached its gate; neither it nor the fixture writes until release.
          return {
            options: () => inputOptions(h, state, group),
            release: () => {
              events.push('release');
              held = false;
            },
          };
        },
      };
      h = await harness(optedConfig, {}, { verificationInputs: provider });
      try {
        const { state, group, attempt, token } = await heldImplementation(h);
        const { verification } = h.running.application.services.runs;
        const options = inputOptions(h, state, group);
        const begun = await verification.begin(
          {
            runId: state.run.id,
            groupId: group.slug,
            attemptSeq: attempt.seq,
            generation: attempt.generation,
            checkId: 'gate',
            invocationId: 'fixture-invocation',
            eventId: 'fixture-start',
          },
          options,
          { secrets: [], redactionSafe: true },
        );
        await h.running.application.services.verificationLogs.append(
          begun.logRef,
          'stdout',
          Buffer.from('all tests passed\n'),
        );
        expect(state.verificationReceipts?.[0]?.status).toBe('running');
        const facts = {
          eventId: 'fixture-exit',
          endedAt: Date.now(),
          exitCode: 0,
          signal: null,
          timedOut: false,
          cancelled: false,
        };
        await verification.finish(state.run.id, begun.id, facts, options);
        const receipt = structuredClone(state.verificationReceipts![0]!);
        expect(receipt.status).toBe('passed');
        expect(receipt.before.complete).toBe(true);
        await expect(
          h.call('report', {
            token,
            verdict: 'done',
            summary: 'claimed success',
            feedback: null,
            questions: null,
            implementation: textImplementation,
          }),
        ).rejects.toThrow(/receipt references/);
        expect(attempt.report).toBeNull();
        expect(held).toBe(false);
        if (mode === 'post-check-edit')
          writeFileSync(join(options.worktree, 'lib.ts'), 'post-check edit\n');
        const implementation = {
          files: ['lib.ts'],
          resolutions: [],
          checks: [{ receiptId: begun.id }],
        };
        const runs = h.running.application.services.runs;
        const write = runs.states.write.bind(runs.states);
        const spy = vi.spyOn(runs.states, 'write').mockImplementation((value) => {
          if (held) events.push('save-under-barrier');
          return write(value);
        });
        events.length = 0;
        const submit = h.call('report', {
          token,
          verdict: 'done',
          summary: 'daemon-observed check',
          feedback: null,
          questions: null,
          implementation,
        });
        if (mode === 'post-check-edit') await expect(submit).rejects.toThrow(/stale|unknown/);
        else {
          await submit;
          expect(events).toEqual(['acquire', 'save-under-barrier', 'release']);
          expect(attempt.report?.implementation).toEqual(implementation);
        }
        spy.mockRestore();
        expect(held).toBe(false);
        expect(state.verificationReceipts).toEqual([receipt]);
        const savedReport = structuredClone(attempt.report);
        const oldApplication = h.running.application;
        await h.restart();
        expect(h.running.application).not.toBe(oldApplication);
        const reopened = h.running.application.services.runs.states.get(state.run.id);
        expect(reopened.verificationReceipts).toEqual([receipt]);
        const reopenedReport = reopened.groups[0]!.attempts.find(
          (one) => one.seq === attempt.seq,
        )?.report;
        // Shutdown can acknowledge the already-frozen report while draining the CLI.
        // Preserve its payload; handoff is daemon-owned lifecycle evidence, not worker history.
        expect(reopenedReport && { ...reopenedReport, handoff: undefined }).toEqual(
          savedReport && { ...savedReport, handoff: undefined },
        );
        const page = await h.running.application.services.verificationLogs.page(
          'system',
          verificationLogScope(receipt),
          receipt.logRef,
          'stdout',
          0,
          1024,
        );
        expect(Buffer.from(page.base64, 'base64').toString()).toBe('all tests passed\n');
        expect(page.complete).toBe(true);
        await h.running.application.services.runs.verification.finish(
          state.run.id,
          begun.id,
          facts,
          options,
        );
        expect(reopened.verificationReceipts).toEqual([receipt]);
      } finally {
        await h.close();
      }
    },
    30_000,
  );

  it('keeps legacy fake-worker text reports across restart without synthesizing receipts', async () => {
    const h = await harness(CONFIG);
    try {
      h.script({
        plan: [{}],
        code: [{ implementation: textImplementation, exitWaitFor: h.gate('exit') }],
      });
      const created = await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        task: 'Legacy fixture',
      });
      await until('legacy fake worker report', () => {
        const state = h.running.application.services.runs.states.get(created.runId);
        return (
          state.groups[0]?.attempts.some((one) => one.stepId === 'code' && one.report !== null) ??
          false
        );
      });
      const state = h.running.application.services.runs.states.get(created.runId);
      const attempt = state.groups[0]!.attempts.find((one) => one.stepId === 'code')!;
      expect(attempt.report?.implementation).toEqual(textImplementation);
      expect(state.verificationReceipts ?? []).toEqual([]);
      expect(attempt.input.review?.verification).toBeUndefined();
      await h.restart();
      const reopened = h.running.application.services.runs.states.get(created.runId);
      expect(
        reopened.groups[0]!.attempts.find((one) => one.seq === attempt.seq)?.report?.implementation,
      ).toEqual(textImplementation);
      expect(reopened.verificationReceipts ?? []).toEqual([]);
    } finally {
      await h.close();
    }
  }, 30_000);
});
