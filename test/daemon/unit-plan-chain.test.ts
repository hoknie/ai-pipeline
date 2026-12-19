import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { databasePath } from '../../src/platform/paths/index.ts';
import { openStorage } from '../feature/storage.ts';
import { input, revision } from '../feature/runs/unit-plan.helpers.ts';
import { finding } from '../feature/runs/review/helpers.ts';
import { managedStep } from '../../src/feature/runs/services/verification/operator/step.ts';
import { git, settle, startRun, until } from './harness.ts';
import {
  agentCalls,
  codeCalls,
  descriptor,
  expire,
  writerFor,
} from './implementation-continuation-helpers.ts';
import { controlledLaunch } from './implementation-supervisor.ts';
import { executionFixture } from './managed-checks-execution.ts';
import {
  acceptWriter,
  assertSingleWriter,
  chainConfig,
  chainScript,
  closeChain,
  current,
  deliveredFile,
  heldStep,
  restartBoundary,
  type ChainFixture,
} from './unit-plan-chain.helpers.ts';
import { singleUnitScope, type VerificationLogPage } from '../../src/feature/runs/types/index.ts';
import type {
  WorkerCheckResult,
  WorkerCheckStatus,
} from '../../src/feature/runs/types/verification/worker.ts';
import { value, worker } from './managed-checks-helpers.ts';

vi.mock('../../src/feature/agents/services/supervisor.ts', async (original) => {
  const native = await original<typeof import('../../src/feature/agents/services/supervisor.ts')>();
  return {
    ...native,
    launchProcess: (...args: Parameters<typeof native.launchProcess>) =>
      controlledLaunch(native.launchProcess, ...args),
  };
});

async function startChain(
  h: Parameters<typeof chainScript>[0],
  scriptUnits?: string[],
  limits: Partial<NonNullable<ReturnType<typeof input>['implementationContinuation']>> = {},
  clarify = false,
  controls?: {
    groups: NonNullable<Parameters<typeof startRun>[1]['groups']>;
    script: Parameters<typeof chainScript>[2];
  },
) {
  chainScript(h, scriptUnits, controls?.script);
  const { runId } = await startRun(h, {
    repository: h.repo,
    pipeline: 'feature',
    ...(controls ? { groups: controls.groups } : { task: 'Deliver three verified units' }),
    unitPlan: { v: 1, stepId: 'code' },
    implementationContinuation: { ...input().implementationContinuation!, ...limits },
  });
  const { group } = current(h, runId);
  const plannerForGroup = () => {
    const runs = h.running.application.services.runs;
    const seq = group.attempts.at(-1)?.seq;
    return agentCalls(h).find((call) => {
      const key = runs.effects.attemptFor(call.workerToken);
      return key?.run === runId && key.group === group.slug && key.seq === seq;
    });
  };
  await until('primary planner is held', () => !!plannerForGroup());
  let planner = plannerForGroup()!;
  if (clarify) {
    await h.call('report', {
      token: planner.workerToken,
      verdict: 'needs_human',
      summary: 'Clarify unit B',
      feedback: bQuestion,
    });
    h.open('plan-0');
    await until('planner question before executable plan', () => group.status === 'needs_human');
    await h.call('answer', { runId, group: group.slug, answer: bAnswer });
    await until('planner after answer is held', () => !!plannerForGroup());
    planner = plannerForGroup()!;
  }
  const plan = revision(current(h, runId).state);
  if (clarify) plan.units[1]!.criteria.push(bCriterion);
  await h.call('report', {
    token: planner.workerToken,
    verdict: 'done',
    summary: 'Three units',
    plan,
  });
  h.open(clarify ? 'plan-1' : 'plan-0');
  return runId;
}

const bQuestion = 'Which representation should unit B preserve?';
const bAnswer = 'Keep the submitted UTF-8 spelling, including Ω.';
const bCriterion = 'B preserves the spelling on every round trip.';

const longOutput = { stdout: `${'x'.repeat(65_535)}é\nend of failed check\n`, stderr: '' };

async function checkFailureAndInputChange(f: ChainFixture, runId: string) {
  const { h } = f;
  const call = await heldStep(h, runId, 'code', 0);
  const { state, group, attempt } = current(h, runId);
  const path = join(call.cwd, 'src/first.ts');
  await until('initial writer bytes', () => existsSync(path));
  expect(readFileSync(path, 'utf8')).toBe('export const first = 1;\n');
  writeFileSync(path, 'export const first = -1;\n');
  const singleUnit = singleUnitScope(state, group, attempt)!;
  const client = await worker(h, call.workerToken);
  try {
    const request = async () =>
      value<WorkerCheckResult>(await client.call('request', { checkId: 'target', singleUnit }));
    const status = async (receiptId: string) =>
      value<WorkerCheckStatus>(await client.call('status', { receiptId }));
    const complete = async (receiptId: string) => {
      await until(
        'sealed receipt and released input lease',
        () =>
          !!state.verificationReceipts?.find((check) => check.id === receiptId)?.completion &&
          !h.running.application.services.runs.checks.hasActive(runId, group.slug),
      );
    };
    const failed = await request();
    expect((await request()).receiptId).toBe(failed.receiptId);
    await f.finish(0, 1);
    await complete(failed.receiptId);
    expect(await status(failed.receiptId)).toMatchObject({ status: 'failed', exitCode: 1 });
    const page = async (stream: 'stdout' | 'stderr', offset: number) =>
      value<VerificationLogPage>(
        await client.call('read_output', {
          receiptId: failed.receiptId,
          stream,
          offset,
          limit: 65_536,
        }),
      );
    const first = await page('stdout', 0);
    expect(first).toMatchObject({ nextOffset: 65_536, eof: false, complete: true });
    const second = await page('stdout', first.nextOffset);
    expect(second).toMatchObject({
      nextOffset: Buffer.byteLength(f.stdout),
      eof: true,
      complete: true,
    });
    expect(
      Buffer.concat([first, second].map(({ base64 }) => Buffer.from(base64, 'base64'))),
    ).toEqual(Buffer.from(f.stdout));
    expect(await page('stdout', 0)).toEqual(first);
    expect(await page('stderr', 0)).toMatchObject({
      base64: '',
      eof: true,
      complete: true,
      losses: [],
    });
    expect((await request()).receiptId).toBe(failed.receiptId);
    expect(f.starts).toBe(1);

    writeFileSync(path, 'export const first = -2;\n');
    const racing = await request();
    expect(racing.receiptId).not.toBe(failed.receiptId);
    await until('changed input starts its own executor', () => f.starts === 2);
    writeFileSync(path, 'export const first = 1;\n');
    await f.finish(1, 0);
    await complete(racing.receiptId);
    const raced = await status(racing.receiptId);
    expect(raced.exitCode).toBe(0);
    expect(raced.status).not.toBe('passed');
    expect(raced.freshness.status).not.toBe('fresh');
    await expect(
      h.call('report', {
        token: call.workerToken,
        singleUnit,
        verdict: 'done',
        summary: 'Stale result must not advance A',
        implementation: {
          files: ['src/first.ts'],
          resolutions: [],
          checks: [{ receiptId: racing.receiptId }],
        },
      }),
    ).rejects.toThrow(/passed|fresh|stale|unknown/);
    expect(group.unitPlan!.cursor).toBe(0);
    expect(attempt.report).toBeNull();
    expect(codeCalls(h)).toHaveLength(1);
    expect(await status(failed.receiptId)).toMatchObject({ status: 'failed', exitCode: 1 });
    return failed.receiptId;
  } finally {
    await client.close();
  }
}

describe('unit-plan chain through real daemon services and controlled fake runtimes', () => {
  it.each([
    { scope: 'unitPlan', route: 'direct', disabled: true },
    { scope: 'unitPlan', route: 'chain', disabled: true },
    { scope: 'singleUnit', route: 'direct', disabled: true },
    { scope: 'singleUnit', route: 'chain', disabled: true },
    { scope: 'singleUnit', route: 'direct', disabled: false },
    { scope: 'singleUnit', route: 'chain', disabled: false },
  ])(
    'P9-45/P9-50: $scope $route disabled=$disabled, replace exactly once after exit proof',
    async ({ scope, route, disabled }) => {
      const target =
        route === 'direct' ? 'runtime: claude, model: sonnet' : 'runtime_chain: managed-writers';
      const source =
        chainConfig
          .replace(
            '    feature:\n',
            `    feature:\n      variants:\n        replacement: { steps: { code: { ${target} } } }\n`,
          )
          .replace(
            'permissions: read, name: Planner,',
            'permissions: read, name: Planner, runtime: opencode,',
          ) +
        (route === 'chain'
          ? `  chains:
    managed-writers:
      name: Managed writers
      mode: on_error
      runtimes: [{ runtime: claude, model: sonnet }]
`
          : '');
      const f = await executionFixture(source, null, {
        environment: { AIP_FAKE_CONTROLLED_TREE: '1', AIP_CLAUDE_BIN: undefined },
        now: () => 1_000_000,
      });
      const { h } = f;
      try {
        const directory = join(h.environment.XDG_CONFIG_HOME!, 'aip');
        mkdirSync(directory, { recursive: true });
        const settings = (enabled: boolean) =>
          writeFileSync(
            join(directory, 'settings.yaml'),
            `runtimes:\n  claude:\n    enabled: ${enabled}\n    command: ${join(import.meta.dirname, '..', 'fakes', 'claude')}\n`,
          );
        settings(true);
        let runId: string;
        if (scope === 'unitPlan') runId = await startChain(h);
        else {
          chainScript(h);
          ({ runId } = await startRun(h, {
            repository: h.repo,
            pipeline: 'feature',
            task: 'Deliver one standalone unit',
            singleUnit: descriptor,
            implementationContinuation: input().implementationContinuation,
          }));
          const planner = await heldStep(h, runId, 'plan', 0);
          await h.call('report', {
            token: planner.workerToken,
            verdict: 'done',
            summary: 'Plan one unit',
          });
          h.open('plan-0');
        }
        await heldStep(h, runId, 'code', 0);
        await settle(h);
        const { state, group, attempt } = current(h, runId);
        expect(group.unitPlan?.cursor).toBe(scope === 'unitPlan' ? 0 : undefined);
        expect(attempt).toMatchObject({ runtime: 'opencode', status: 'running' });
        expect(state.run.config.runtimes.claude.enabled).toBe(true);
        const writer = writerFor(h, 0);
        const before = structuredClone(state);
        const change = () => h.call('run_variant', { runId, variant: 'replacement' });
        if (disabled) {
          settings(false);
          await expect(change()).rejects.toThrow(/unavailable in current launch settings/);
          expect(structuredClone(state)).toEqual(before);
          expect(writer.stopped).toBe(false);
          expect(codeCalls(h)).toHaveLength(1);
          settings(true);
        }
        await change();
        await until('daemon asks the old writer to stop', () => writer.stopped);
        writer.allowExit();
        await until('old CLI exits without its tree proof', () => writer.cliExited);
        expect(codeCalls(h)).toHaveLength(1);
        await writer.proveExit();
        await heldStep(h, runId, 'code', 1);
        expect(state.run.variant).toBe('replacement');
        expect(attempt).toMatchObject({ status: 'cancelled', reason: { kind: 'variant' } });
        expect(current(h, runId).attempt).toMatchObject({
          seq: attempt.seq + 1,
          runtime: 'claude',
        });
        expect(codeCalls(h)).toHaveLength(2);
      } finally {
        await closeChain(h);
      }
    },
    30_000,
  );

  it('P9-47: failed human answer preserves the passed-final question on disk and live; retry issues one planner', async () => {
    const f = await executionFixture(
      chainConfig.replace(
        '{ id: code, specialist: coder }',
        '{ id: code, specialist: coder, human_review: true }',
      ),
      null,
      { environment: { AIP_FAKE_CONTROLLED_TREE: '1' }, now: () => 1_000_000 },
    );
    const { h } = f;
    try {
      const runId = await startChain(h);
      for (let index = 0; index < 3; index++) await acceptWriter(f, runId, index);
      await f.finish(3, 0);
      const { group } = current(h, runId);
      await until('human review of passed final', () => group.status === 'needs_human');
      expect(group.unitPlan?.final?.status).toBe('passed');
      const view = ({ status, pending, decisions, attempts, question, humanOnly }: typeof group) =>
        structuredClone({
          status,
          pending,
          decisions,
          seq: attempts.at(-1)?.seq,
          question,
          humanOnly,
        });
      const before = view(group);
      const readDisk = () => {
        const store = openStorage(databasePath(h.state));
        try {
          return view(store.runs.loadRun(runId)!.groups[0]!);
        } finally {
          store.database.close();
        }
      };
      expect(readDisk()).toEqual(before);
      const db = h.running.application.database;
      const answer = 'request changes: Fix parser';
      db.exec(`CREATE TRIGGER fail_managed_answer BEFORE INSERT ON groups
        WHEN NEW.run_id = '${runId}' AND NEW.slug = '${group.slug}'
        AND instr(NEW.decisions_json, '${answer}') > 0
        BEGIN SELECT RAISE(ABORT, 'injected managed answer save failure'); END`);
      const send = () => h.call('answer', { runId, group: group.slug, answer });
      try {
        await expect(send()).rejects.toThrow('request failed');
      } finally {
        db.exec('DROP TRIGGER fail_managed_answer');
      }
      expect(readDisk()).toEqual(before);
      expect(view(group)).toEqual(before);
      expect(agentCalls(h).filter((call) => call.step === 'plan')).toHaveLength(1);
      await send();
      await heldStep(h, runId, 'plan', 1);
      expect(agentCalls(h).filter((call) => call.step === 'plan')).toHaveLength(2);
      expect(group.decisions).toHaveLength(before.decisions.length + 1);
      expect(group.decisions.at(-1)?.answer).toBe(answer);
      expect(readDisk()).toEqual(view(group));
    } finally {
      await closeChain(h);
    }
  }, 30_000);

  it('fences B and persists A→B→C across writer-free A/B and B/C restarts before the final review', async () => {
    const f = await executionFixture(chainConfig, null, {
      environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
      now: () => 1_000_000,
    });
    const { h } = f;
    try {
      chainScript(h);
      const { runId } = await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        task: 'Implement A, then B, then C with separately verified handoffs',
        unitPlan: { v: 1, stepId: 'code' },
        implementationContinuation: input().implementationContinuation,
      });
      const planner = await heldStep(h, runId, 'plan', 0);
      const groupId = current(h, runId).group.slug;
      const originalPlan = revision(current(h, runId).state);
      await h.call('report', {
        token: planner.workerToken,
        verdict: 'done',
        summary: 'Three dependent independently verified units',
        plan: originalPlan,
      });
      expect(current(h, runId).group.unitPlan).toBeUndefined();
      h.open('plan-0');

      const first = await acceptWriter(f, runId, 0, true);
      await restartBoundary(h, runId, 1);
      const second = await heldStep(h, runId, 'code', 1);
      let snapshot = current(h, runId);
      expect(snapshot.group.unitPlan!.cursor).toBe(1);
      expect(snapshot.group.singleUnit!.unitId).toBe('second');
      expect(snapshot.group.unitPlan!.units.map((unit) => unit.status)).toEqual([
        'accepted',
        'active',
        'planned',
      ]);
      // A passed target is real evidence, but it cannot certify B's different assignment.
      await expect(
        h.call('report', {
          token: second.workerToken,
          singleUnit: singleUnitScope(snapshot.state, snapshot.group, snapshot.attempt),
          verdict: 'done',
          summary: 'B tries to reuse A evidence',
          implementation: {
            files: ['src/second.ts'],
            resolutions: [],
            checks: [{ receiptId: first.receiptId }],
          },
        }),
      ).rejects.toThrow();
      await settle(h);
      expect(snapshot.group.unitPlan!.cursor).toBe(1);
      expect(snapshot.attempt.report).toBeNull();
      expect(codeCalls(h)).toHaveLength(2);
      expect(agentCalls(h).some((call) => call.step === 'review' || call.step === 'qa')).toBe(
        false,
      );
      expect(existsSync(join(h.repo, 'src/first.ts'))).toBe(false);
      assertSingleWriter(h, runId);

      await acceptWriter(f, runId, 1, true);
      await restartBoundary(h, runId, 2);
      await heldStep(h, runId, 'code', 2);
      expect(current(h, runId).group.unitPlan!.cursor).toBe(2);
      await acceptWriter(f, runId, 2);
      await until('writer-free independent final starts', () => f.starts === 4);
      snapshot = current(h, runId);
      expect(snapshot.group.unitPlan!.cursor).toBe(3);
      expect(snapshot.group.unitPlan!.units.every((unit) => unit.status === 'accepted')).toBe(true);
      expect(snapshot.group.unitPlan!.final?.status).toBe('running');
      expect(snapshot.group.unitPlan!.assignments.map((unit) => unit.unitId)).toEqual([
        'first',
        'second',
        'third',
      ]);
      expect(
        snapshot.group.unitPlan!.assignments.every((unit) =>
          unit.admissions.every((admission) => admission.exited && admission.runtimeExited),
        ),
      ).toBe(true);
      const accepted = structuredClone(snapshot.group.unitPlan!.units);
      await expect(h.call('apply', { runId })).rejects.toThrow();
      expect(agentCalls(h).filter((call) => call.step === 'review')).toHaveLength(0);
      await f.finish(3, 0);
      await heldStep(h, runId, 'review', 0);
      snapshot = current(h, runId);
      expect(snapshot.group.unitPlan!.units).toEqual(accepted);
      expect(snapshot.group.unitPlan!.final?.status).toBe('passed');
      expect(codeCalls(h)).toHaveLength(3);
      expect(snapshot.attempt.input.review!.implementation!.files).toEqual([
        'src/first.ts',
        'src/second.ts',
        'src/third.ts',
      ]);

      await expect(h.call('apply', { runId })).rejects.toThrow();
      expect(existsSync(join(h.repo, 'src/first.ts'))).toBe(false);
      expect(codeCalls(h)).toHaveLength(3);
      expect(new Set(codeCalls(h).map((call) => call.cwd)).size).toBe(1);
      expect(current(h, runId).state.run.id).toBe(runId);
      expect(current(h, runId).group.slug).toBe(groupId);
      assertSingleWriter(h, runId);
    } finally {
      await closeChain(h);
    }
  }, 60_000);

  it('P10-R01/R02: saved failure, input race and final-only retry before review, QA and delivery', async () => {
    let now = 1_000_000;
    const f = await executionFixture(chainConfig, null, {
      environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
      now: () => now,
      output: longOutput,
    });
    const { h } = f;
    try {
      const runId = await startChain(h);
      const failedTarget = await checkFailureAndInputChange(f, runId);
      for (let index = 0; index < 3; index++) {
        const target = await acceptWriter(f, runId, index);
        expect(target.receiptId).not.toBe(failedTarget);
        expect(current(h, runId).group.unitPlan!.cursor).toBe(index + 1);
        await expect(h.call('apply', { runId })).rejects.toThrow();
      }
      const { state, group, attempt: lastWriter } = current(h, runId);
      const live = (at: number) => managedStep(state, group, 'code', null, at)!;
      const history = () => managedStep(state, group, 'code', lastWriter.seq, now, true)!;
      const writerWall = history().time.wallMs;
      expect(writerWall).toBe(0);
      now += 1000;
      expect(live(now)).toMatchObject({
        phase: 'active',
        finalGate: 'running',
        time: { wallMs: 1000 },
      });
      const handoffs = structuredClone(group.unitPlan!.units);
      await f.finish(5, 1);
      await until(
        'failed final is terminal and released',
        () =>
          group.status === 'failed' &&
          group.unitPlan?.final?.status === 'failed' &&
          !h.running.application.services.runs.checks.hasActive(runId, group.slug),
      );
      expect(
        agentCalls(h).filter((call) => call.step === 'review' || call.step === 'qa'),
      ).toHaveLength(0);
      await expect(h.call('apply', { runId })).rejects.toThrow();
      expect(f.starts).toBe(6);
      await h.call('retry', { runId, group: group.slug });
      await f.finish(6, 0);
      const reviewer = await heldStep(h, runId, 'review', 0);
      expect(group.unitPlan!.units).toEqual(handoffs);
      expect(
        state
          .verificationReceipts!.filter((check) => check.scope === 'final')
          .map((check) => check.status),
      ).toEqual(['failed', 'passed']);
      expect(live(now + 60_000)).toMatchObject({
        phase: 'complete',
        finalGate: 'passed',
        time: { wallMs: 1000 },
      });
      expect(history().time.wallMs).toBe(writerWall);
      await expect(h.call('apply', { runId })).rejects.toThrow();
      await h.call('report', {
        token: reviewer.workerToken,
        verdict: 'done',
        summary: 'Review accepts the complete chain',
        review: { findings: [], resolved: [] },
      });
      h.open('review-0');
      const qa = await heldStep(h, runId, 'qa', 0);
      await expect(h.call('apply', { runId })).rejects.toThrow();
      await h.call('report', {
        token: qa.workerToken,
        verdict: 'done',
        summary: 'QA accepts all three units',
      });
      h.open('qa-0');
      await h.waitFor(runId, (view) => view.groups[0]?.status === 'merged');
      expect(existsSync(join(h.repo, 'src/first.ts'))).toBe(false);
      await h.call('apply', { runId });
      await h.waitFor(runId, (view) => view.delivery.applied === 1);
      const deliveredHead = git(h.repo, 'rev-parse', 'HEAD');
      await expect(h.call('apply', { runId, groups: [group.slug] })).rejects.toThrow(
        'already delivered',
      );
      expect(git(h.repo, 'rev-parse', 'HEAD')).toBe(deliveredHead);
      expect(deliveredFile(h, 'first')).toBe('export const first = 1;\n');
      expect(deliveredFile(h, 'second')).toBe('export const second = 2;\n');
      expect(deliveredFile(h, 'third')).toBe('export const third = 3;\n');
      expect(codeCalls(h)).toHaveLength(3);
      expect(new Set(codeCalls(h).map((call) => call.cwd)).size).toBe(1);
      expect(f.starts).toBe(7);
      assertSingleWriter(h, runId);
    } finally {
      await closeChain(h);
    }
  }, 60_000);

  it.each(['retained', 'missing'] as const)(
    'P10-R03: B timeout with %s history keeps A and sends the correct context',
    async (history) => {
      let now = 1_000_000;
      const f = await executionFixture(chainConfig, null, {
        environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
        now: () => now,
      });
      const { h } = f;
      try {
        const runId = await startChain(h, ['first', 'second', 'second', 'third'], {}, true);
        const a = await acceptWriter(f, runId, 0);
        const firstB = await heldStep(h, runId, 'code', 1);
        const { state, group, attempt } = current(h, runId);
        const acceptedA = structuredClone(group.unitPlan!.units[0]);
        expect(acceptedA).toMatchObject({
          status: 'accepted',
          handoff: { seq: a.scope.attemptSeq },
        });
        expect(group.unitPlan!.cursor).toBe(1);
        expect(group.singleUnit?.unitId).toBe('second');
        await until('B writes its retained file', () =>
          existsSync(join(firstB.cwd, 'src/second.ts')),
        );
        const partial = join(firstB.cwd, 'src/b-notes.txt');
        writeFileSync(partial, 'B private draft\n');
        const oldScope = singleUnitScope(state, group, attempt)!;
        const { receiptId } = (await h.call('worker_check_request', {
          token: firstB.workerToken,
          singleUnit: oldScope,
          checkId: 'target',
        })) as WorkerCheckResult;
        await f.finish(1, 1);
        await until('B failing target persisted', () => f.releases === 2);
        const receipts = structuredClone(state.verificationReceipts);
        const read = { receiptId, stream: 'stdout', offset: 0, limit: 4096 };
        const writer = writerFor(h, 1);
        expect(firstB.message).toContain(bCriterion);
        if (history === 'missing') unlinkSync(join(firstB.home, 'opencode.db'));
        now += 2000;
        await expire(h, runId, attempt.seq);
        await until('B stopping before tree proof', () => writer.stopped);
        writer.allowExit();
        await until('B CLI exit persisted', () =>
          group.singleUnit!.admissions.some(
            (admission) =>
              admission.admissionId === oldScope.admissionId && !!admission.pendingExit,
          ),
        );
        await expect(
          h.call('worker_check_request', {
            token: firstB.workerToken,
            singleUnit: oldScope,
            checkId: 'target',
          }),
        ).rejects.toThrow();
        expect(group.unitPlan!.cursor).toBe(1);
        expect(codeCalls(h)).toHaveLength(2);
        expect(f.starts).toBe(2);
        const oldClient = await worker(h, firstB.workerToken);
        try {
          expect((await oldClient.call('read_output', read)).isError).toBe(true);
          await expect(
            h.call('report', {
              token: firstB.workerToken,
              singleUnit: oldScope,
              verdict: 'done',
              summary: 'Late retired writer',
            }),
          ).rejects.toThrow();
        } finally {
          await oldClient.close();
        }
        await writer.proveExit();
        const secondB = await heldStep(h, runId, 'code', 2);
        expect(secondB.cwd).toBe(firstB.cwd);
        expect(secondB.workerToken).not.toBe(firstB.workerToken);
        expect(secondB.resume).toBe(history === 'missing' ? null : firstB.sessionId);
        const dispatch = `${secondB.prompt}\n${secondB.message}`;
        const rendered = dispatch
          .split('\n')
          .find((line) => line.startsWith('{"version":1,"provenance":'));
        expect(rendered).toBeDefined();
        expect(Buffer.byteLength(rendered!)).toBeLessThanOrEqual(32 * 1024);
        expect(JSON.parse(rendered!)).toMatchObject({
          provenance: { mode: history === 'missing' ? 'full' : 'delta' },
          facts: {
            checks: expect.arrayContaining(
              [{ receiptId, outcome: 'failed' }].map((item) => expect.objectContaining(item)),
            ),
          },
          records: expect.arrayContaining([
            expect.objectContaining({
              kind: 'cursor',
              value: expect.objectContaining({ currentUnit: 'second' }),
            }),
            expect.objectContaining({
              kind: 'decision',
              authority: 'canonical',
              value: expect.objectContaining({ question: bQuestion, answer: bAnswer, by: 'human' }),
            }),
          ]),
        });
        if (history === 'missing') expect(dispatch).toContain(bCriterion);
        expect(dispatch).not.toContain(firstB.workerToken);
        expect(readFileSync(partial, 'utf8')).toBe('B private draft\n');
        expect(group.unitPlan!.cursor).toBe(1);
        expect(group.singleUnit?.unitId).toBe('second');
        expect(group.unitPlan!.units[0]).toEqual(acceptedA);
        expect(state.verificationReceipts).toEqual(receipts);
        expect(codeCalls(h)).toHaveLength(3);
        expect(f.starts).toBe(2);
        // Remove the unrelated draft so the B handoff contains just the assigned file.
        unlinkSync(partial);
        await acceptWriter(f, runId, 2);
        await heldStep(h, runId, 'code', 3);
        expect(group.unitPlan!.cursor).toBe(2);
        expect(group.singleUnit?.unitId).toBe('third');
        expect(group.unitPlan!.units[0]).toEqual(acceptedA);
        expect(f.starts).toBe(3);
        assertSingleWriter(h, runId);
      } finally {
        await closeChain(h);
      }
    },
    30_000,
  );

  it('P10-R07: spending in A and B leaves no admissible window for C across restart', async () => {
    let now = 1_000_000;
    const f = await executionFixture(chainConfig, null, {
      environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
      now: () => now,
    });
    const { h } = f;
    try {
      const answer = 'Use the default for this fixture';
      const heldQuestion = (name: string) => [
        { waitFor: h.gate(name), verdict: 'needs_human' as const, feedback: `${name} question` },
        { waitFor: h.gate(`${name}-answered`), noReport: true },
      ];
      const destinations = ['budget', 'observer', 'budget', 'budget', 'budget'];
      const runId = await startChain(h, undefined, { stepAgentMs: 2500 }, false, {
        groups: ['Budget', 'Observer', 'Autopilot', 'Incident'].map((title) => ({
          title,
          task: title,
        })),
        script: {
          'plan@Observer': heldQuestion('observer-question'),
          'plan@Autopilot': heldQuestion('queue-question'),
          'plan@Incident': [{ waitFor: h.gate('incident'), noReport: true, exitCode: 1 }],
          repair: [
            {
              realWorker: true,
              toolCalls: ['answer', 'answer', 'retry', 'cancel', 'cancel'].map((action, index) => ({
                name: `swarm_repair_${action}`,
                arguments: {
                  ...(index === 4 ? {} : { group: destinations[index] }),
                  ...(action === 'answer' ? { answer } : {}),
                  ...(action === 'cancel' ? { reason: 'Fixture asks to cancel' } : {}),
                },
              })),
            },
          ],
        },
      });
      await heldStep(h, runId, 'code', 0);
      now += 750;
      await acceptWriter(f, runId, 0);
      await heldStep(h, runId, 'code', 1);
      now += 1600;
      await acceptWriter(f, runId, 1);
      const { group } = current(h, runId);
      await until('step-wide stop before C', () => group.status === 'needs_human');
      expect(group.unitPlan!.cursor).toBe(2);
      expect(group.unitPlan!.units.map((unit) => unit.status)).toEqual([
        'accepted',
        'accepted',
        'planned',
      ]);
      expect(group.singleUnit!.spentMs).toBe(2350);
      expect(group.reason).toContain('step_agent');
      expect(group.humanOnly).toBeTruthy();
      const saved = structuredClone(group.singleUnit);
      const { state } = current(h, runId);
      const observerControl = state.groups.find((item) => item.slug === 'observer')!;
      const autoControl = state.groups.find((item) => item.slug === 'autopilot')!;
      h.open('observer-question');
      await until(
        'observer control waiting for an ordinary answer',
        () => observerControl.status === 'needs_human',
      );
      await h.call('repository_add', { path: h.repo });
      await h.call('observers_set', {
        settings: {
          enabled: true,
          maxRepairs: 1,
          projects: [{ repository: h.repo, maxWorkers: null }],
        },
      });
      h.open('incident');
      const tools = join(h.fakeState, 'tools.jsonl');
      const results = () =>
        existsSync(tools)
          ? readFileSync(tools, 'utf8')
              .trim()
              .split('\n')
              .map((line) => JSON.parse(line))
          : [];
      await until(
        'repair worker sent the five real MCP actions',
        () => results().length === destinations.length,
      );
      expect(results().map((item) => !!item.result.isError)).toEqual([
        true,
        false,
        true,
        true,
        true,
      ]);
      expect(
        results()
          .filter((_, index) => index !== 1)
          .map((item) => item.result.content[0].text),
      ).toEqual([
        expect.stringContaining('for a person only'),
        expect.stringContaining('continuation budget: step_agent'),
        expect.stringContaining('for a person only'),
        expect.stringContaining('for a person only'),
      ]);
      expect(observerControl.decisions).toEqual([
        expect.objectContaining({ by: 'observer', answer }),
      ]);

      await h.call('queue_start', { repository: h.repo });
      h.open('queue-question');
      await until(
        'queue control waiting for auto-answer',
        () => autoControl.status === 'needs_human',
      );
      await h.call('queue_settings', {
        repository: h.repo,
        autoAnswer: true,
        autopilotAnswer: answer,
      });
      await until(
        'running queue really auto-answered ordinary question',
        () => autoControl.decisions.length === 1,
      );
      expect(autoControl.decisions).toEqual([expect.objectContaining({ by: 'autopilot', answer })]);
      // A managed budget stop is not a specialist question. Also exercise the
      // downstream guard against an already selected/late automation answer.
      const runs = h.running.application.services.runs;
      for (const by of ['autopilot', 'observer'] as const) {
        await expect(
          runs.engine.serial(() =>
            runs.engine.apply(state, { kind: 'answer', group: group.slug, answer, by }),
          ),
        ).rejects.toThrow(/only for a person/);
      }
      expect(group.singleUnit).toEqual(saved);
      expect(group.decisions).toEqual([]);
      await h.restart();
      await settle(h);
      const restored = current(h, runId).group;
      expect(restored.singleUnit).toEqual(saved);
      expect(restored.unitPlan!.cursor).toBe(2);
      expect(restored).toMatchObject({
        status: 'needs_human',
        humanOnly: group.humanOnly,
        decisions: [],
      });
      expect(restored.reason).toContain('step_agent');
      expect(codeCalls(h)).toHaveLength(2);
      expect(agentCalls(h).filter((call) => call.step === 'repair')).toHaveLength(1);
      expect(f.starts).toBe(2);
      await expect(h.call('apply', { runId })).rejects.toThrow();
    } finally {
      await closeChain(h);
    }
  }, 30_000);

  it.each([
    {
      scenario:
        'replans a late finding on first A rather than last C by CAS and invalidates both stable IDs',
      units: ['first', 'third'],
      completeRepair: false,
    },
    {
      scenario:
        'repairs a reviewed A through fresh final verification, review closure, QA and delivery',
      units: ['first'],
      completeRepair: true,
    },
  ])(
    '$scenario',
    async ({ units, completeRepair }) => {
      const f = await executionFixture(chainConfig, null, {
        environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
        now: () => 1_000_000,
      });
      const { h } = f;
      try {
        chainScript(h, units);
        const { runId } = await startRun(h, {
          repository: h.repo,
          pipeline: 'feature',
          task: completeRepair
            ? 'Implement A and complete the reviewed repair lifecycle'
            : 'Implement A then C and independently review the composed result',
          unitPlan: { v: 1, stepId: 'code' },
          implementationContinuation: input().implementationContinuation,
        });
        const planner = await heldStep(h, runId, 'plan', 0);
        const groupId = current(h, runId).group.slug;
        const originalPlan = revision(current(h, runId).state);
        originalPlan.units = completeRepair
          ? [originalPlan.units[0]!]
          : [originalPlan.units[0]!, { ...originalPlan.units[2]!, dependsOn: ['first'] }];
        await h.call('report', {
          token: planner.workerToken,
          verdict: 'done',
          summary: 'Explicit stable units with independent final verification',
          plan: originalPlan,
        });
        h.open('plan-0');
        await acceptWriter(f, runId, 0);
        if (!completeRepair) await acceptWriter(f, runId, 1);
        await until('original independent final starts', () => f.starts === units.length + 1);
        await f.finish(units.length, 0);
        const reviewer = await heldStep(h, runId, 'review', 0);
        let snapshot = current(h, runId);
        const accepted = structuredClone(snapshot.group.unitPlan!.units);
        expect(snapshot.group.unitPlan!.final?.status).toBe('passed');
        expect(snapshot.attempt.input.review!.implementation!.files).toEqual(
          units.map((unit) => `src/${unit}.ts`),
        );

        const late = finding('A-late', {
          file: 'src/first.ts:1',
          scenario: 'The first unit breaks when consumed by the complete chain',
          evidence: completeRepair
            ? 'Independent review exposes a first-unit defect'
            : 'Review of the composed A→C result exposes the first-unit defect',
        });
        await h.call('report', {
          token: reviewer.workerToken,
          verdict: 'rejected',
          summary: 'Late blocking finding belongs to A',
          review: { findings: [late], resolved: [] },
        });
        h.open('review-0');
        const recovery = await heldStep(h, runId, 'plan', 1);
        snapshot = current(h, runId);
        expect(snapshot.attempt.input.review?.role).toBe('recovery');
        expect(snapshot.attempt.input.review?.findings.map((one) => one.id)).toContain(late.id);
        expect(codeCalls(h)).toHaveLength(units.length);
        const replacement = structuredClone(originalPlan);
        replacement.revision = 'p2';
        replacement.parentRevision = 'p1';
        replacement.units[0] = {
          ...replacement.units[0]!,
          unitRevision: 'first-2',
          goal: 'Repair the late first-unit finding in the composed chain',
          findingRefs: [late.id],
        };
        const strategy = {
          summary: 'Repair A in place and rerun the independent final gate',
          slices: [
            {
              title: 'Repair A',
              acceptance: 'The late composed-chain finding no longer reproduces',
            },
          ],
        };
        await expect(
          h.call('report', {
            token: recovery.workerToken,
            verdict: 'done',
            summary: 'Stale recovery parent must not replace accepted evidence',
            plan: { ...replacement, parentRevision: 'p0' },
            strategy,
          }),
        ).rejects.toThrow(/stale parent/);
        expect(snapshot.group.unitPlan!.revision.revision).toBe('p1');
        expect(snapshot.group.unitPlan!.units).toEqual(accepted);
        await h.call('report', {
          token: recovery.workerToken,
          verdict: 'done',
          summary: 'CAS replacement covers the late A finding',
          plan: replacement,
          strategy,
        });
        h.open('plan-1');
        await heldStep(h, runId, 'code', units.length);
        snapshot = current(h, runId);
        expect(snapshot.group.unitPlan!.revision.revision).toBe('p2');
        expect(snapshot.group.unitPlan!.history).toHaveLength(1);
        expect(snapshot.group.unitPlan!.history[0]!.units).toEqual(accepted);
        expect(snapshot.group.unitPlan!.units.every((unit) => unit.handoff === undefined)).toBe(
          true,
        );
        expect(snapshot.group.unitPlan!.units.map((unit) => unit.status)).toEqual(
          completeRepair ? ['active'] : ['active', 'planned'],
        );
        expect(snapshot.group.singleUnit).toMatchObject({
          unitId: 'first',
          planRevision: 'p2',
          unitRevision: 'first-2',
        });
        expect(new Set(codeCalls(h).map((call) => call.cwd)).size).toBe(1);
        expect(current(h, runId).state.run.id).toBe(runId);
        expect(current(h, runId).group.slug).toBe(groupId);
        assertSingleWriter(h, runId);
        if (!completeRepair) {
          expect(codeCalls(h)).toHaveLength(3);
          expect(snapshot.group.unitPlan!.revision.units.map((unit) => unit.id)).toEqual([
            'first',
            'third',
          ]);
          await expect(h.call('apply', { runId })).rejects.toThrow();
          return;
        }
        await acceptWriter(f, runId, 1);
        await until('revised final starts', () => f.starts === 4);
        expect(
          current(h, runId).state.verificationReceipts!.filter(
            (receipt) =>
              receipt.planRevision === 'p2' &&
              receipt.scope === 'target' &&
              receipt.status === 'passed',
          ),
        ).toHaveLength(1);
        await expect(h.call('apply', { runId })).rejects.toThrow();
        await f.finish(3, 0);
        const finalReviewer = await heldStep(h, runId, 'review', 1);
        await h.call('report', {
          token: finalReviewer.workerToken,
          verdict: 'done',
          summary: 'Independently verified the first-unit repair',
          review: {
            findings: [],
            resolved: [
              {
                id: late.id,
                evidence: 'Read A and reproduced the composed-chain regression; now fixed',
              },
            ],
          },
        });
        h.open('review-1');
        const qa = await heldStep(h, runId, 'qa', 0);
        await expect(h.call('apply', { runId })).rejects.toThrow();
        await h.call('report', {
          token: qa.workerToken,
          verdict: 'done',
          summary: 'QA accepts the complete chain after repaired final verification',
        });
        h.open('qa-0');
        await h.waitFor(runId, (view) => view.groups[0]?.status === 'merged');
        expect(existsSync(join(h.repo, 'src/first.ts'))).toBe(false);
        await h.call('apply', { runId });
        expect(deliveredFile(h, 'first')).toBe('export const first = 4;\n');
        expect(existsSync(join(h.repo, 'src/third.ts'))).toBe(false);
        expect(existsSync(join(h.repo, 'src/second.ts'))).toBe(false);
        expect(codeCalls(h)).toHaveLength(2);
        expect(new Set(codeCalls(h).map((call) => call.cwd)).size).toBe(1);
        expect(current(h, runId).state.run.id).toBe(runId);
        expect(current(h, runId).group.slug).toBe(groupId);
        assertSingleWriter(h, runId);
      } finally {
        await closeChain(h);
      }
    },
    60_000,
  );
});
