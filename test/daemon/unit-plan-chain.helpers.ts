import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';

import { singleUnitScope } from '../../src/feature/runs/types/index.ts';
import type { WorkerCheckResult } from '../../src/feature/runs/types/verification/worker.ts';
import { planConfig } from '../feature/runs/unit-plan.helpers.ts';
import { until, type Harness } from './harness.ts';
import { agentCalls, codeCalls, writerFor } from './implementation-continuation-helpers.ts';
import { writers } from './implementation-supervisor.ts';
import { executionFixture } from './managed-checks-execution.ts';

export const chainConfig =
  planConfig
    .replace(
      'coder: { name: Coder, runtime: opencode, model: anthropic/sonnet }',
      'coder: { name: Coder, runtime: opencode, model: anthropic/sonnet, permissions: full }',
    )
    .replace(
      'strong: { name: Strong coder, runtime: opencode, model: openai/strong }',
      'strong: { name: Strong coder, runtime: opencode, model: openai/strong, permissions: full }',
    )
    .replace(
      'required_checks: [npm run check]',
      'required_checks: [npm run check], verification: { v: 1, revision: catalog-1, checks: [{ id: target, command: npm test, scope: target, source: fixture, revision: c1, argv: [npm, test], cwd: . }, { id: gate, command: npm run check, scope: final, source: fixture, revision: c1, argv: [npm, run, check], cwd: . }] }',
    ) + '  delivery: { auto: false }\n';

export type ChainFixture = Awaited<ReturnType<typeof executionFixture>>;

export function current(h: Harness, runId: string) {
  const state = h.running.application.services.runs.states.get(runId);
  const group = state.groups[0]!;
  return { state, group, attempt: group.attempts.at(-1)! };
}

export function assertSingleWriter(h: Harness, runId: string) {
  const { group } = current(h, runId);
  const assignments = [
    ...(group.unitPlan?.assignments ?? []),
    ...(group.singleUnit ? [group.singleUnit] : []),
  ];
  const owners = new Set(
    assignments.flatMap((unit) =>
      unit.admissions.filter((a) => a.spawned && !a.runtimeExited).map((a) => a.admissionId),
    ),
  );
  expect(owners.size).toBeLessThanOrEqual(1);
  expect(
    writers.filter(
      (writer) => codeCalls(h).some((call) => call.cwd === writer.cwd) && !writer.cliExited,
    ).length,
  ).toBeLessThanOrEqual(1);
}

export async function heldStep(h: Harness, runId: string, step: string, index: number) {
  await until(`held ${step} ${index}`, () => {
    const { attempt } = current(h, runId);
    return (
      agentCalls(h).filter((call) => call.step === step).length > index &&
      attempt.stepId === step &&
      attempt.status === 'running' &&
      !!attempt.sessionId
    );
  });
  return agentCalls(h).filter((call) => call.step === step)[index]!;
}

export async function targetCheck(f: ChainFixture, runId: string, index: number) {
  const { h } = f;
  const call = await heldStep(h, runId, 'code', index);
  const { state, group, attempt } = current(h, runId);
  const scope = singleUnitScope(state, group, attempt)!;
  assertSingleWriter(h, runId);
  const executionIndex = f.starts;
  const result = (await h.call('worker_check_request', {
    token: call.workerToken,
    singleUnit: scope,
    checkId: 'target',
  })) as WorkerCheckResult;
  await f.finish(executionIndex, 0);
  await until(
    'supervised target receipt sealed',
    () =>
      state.verificationReceipts?.find((receipt) => receipt.id === result.receiptId)?.status ===
      'passed',
  );
  await until(
    'target executor releases input protection',
    () => !h.running.application.services.runs.checks.hasActive(runId, group.slug),
  );
  return { call, scope, receiptId: result.receiptId };
}

export async function acceptWriter(
  f: ChainFixture,
  runId: string,
  index: number,
  freezeBeforeProof = false,
) {
  const { h } = f;
  const call = await heldStep(h, runId, 'code', index);
  const { state, group, attempt } = current(h, runId);
  const unit = group.singleUnit!.unitId;
  const file = `src/${unit}.ts`;
  const value =
    unit === 'first'
      ? group.unitPlan!.revision.revision === 'p2'
        ? 4
        : 1
      : unit === 'second'
        ? 2
        : 3;
  const expected = `export const ${unit} = ${value};\n`;
  await until(
    `fake writes ${file}`,
    () =>
      existsSync(join(call.cwd, file)) && readFileSync(join(call.cwd, file), 'utf8') === expected,
  );
  const checked = await targetCheck(f, runId, index);
  await h.call('report', {
    token: checked.call.workerToken,
    singleUnit: checked.scope,
    verdict: 'done',
    summary: `Implemented ${unit}`,
    implementation: {
      files: [file],
      resolutions: (attempt.input.review?.findings ?? []).map((finding) => ({
        id: finding.id,
        change: 'Repair the first unit without changing dependent units',
        tests: 'Supervised target receipt covers the repaired input',
      })),
      checks: [{ receiptId: checked.receiptId }],
    },
  });
  h.open(`code-${index}`);
  await until('fake CLI exits before its external tree proof', () => writerFor(h, index).cliExited);
  if (freezeBeforeProof) {
    const runs = h.running.application.services.runs;
    await runs.engine.serial(() => runs.engine.apply(state, { kind: 'hold', hold: 'frozen' }));
  }
  await writerFor(h, index).proveExit();
  await until(
    `committed handoff for ${unit}`,
    () =>
      group.unitPlan?.units.some(
        (one) => one.handoff?.seq === attempt.seq && one.status === 'accepted',
      ) === true,
  );
  expect(attempt.report?.handoff).toBe('accepted');
  expect(
    state.verificationReceipts!.find((receipt) => receipt.id === checked.receiptId),
  ).toMatchObject({
    status: 'passed',
    unitId: unit,
    attemptSeq: attempt.seq,
    scope: 'target',
  });
  assertSingleWriter(h, runId);
  return checked;
}

/** Freeze is a real daemon control event, not fabricated admission/check/exit evidence. */
export async function restartBoundary(h: Harness, runId: string, completed: number) {
  let snapshot = current(h, runId);
  expect(snapshot.state.run.hold).toBe('frozen');
  expect(snapshot.group.status).toBe('queued');
  expect(snapshot.group.unitPlan!.cursor).toBe(completed);
  expect(codeCalls(h)).toHaveLength(completed);
  expect(snapshot.group.singleUnit!.admissions.every((a) => a.exited && a.runtimeExited)).toBe(
    true,
  );
  const accepted = structuredClone(snapshot.group.unitPlan);
  await h.restart();
  snapshot = current(h, runId);
  expect(snapshot.state.run.hold).toBe('frozen');
  expect(snapshot.group.status).toBe('queued');
  expect(snapshot.group.unitPlan).toEqual(accepted);
  expect(codeCalls(h)).toHaveLength(completed);
  assertSingleWriter(h, runId);
  const runs = h.running.application.services.runs;
  await runs.engine.serial(() => runs.engine.apply(snapshot.state, { kind: 'hold', hold: null }));
}

export function chainScript(
  h: Harness,
  units = ['first', 'second', 'third'],
  extra: Parameters<Harness['script']>[0] = {},
) {
  const held = (gate: string) => ({ waitFor: h.gate(gate), noReport: true });
  h.script({
    plan: [held('plan-0'), held('plan-1')],
    code: [...units, ...units].map((unit, index) => ({
      ...held(`code-${index}`),
      write: {
        [`src/${unit}.ts`]: `export const ${unit} = ${unit === 'first' ? (index >= units.length ? 4 : 1) : unit === 'second' ? 2 : 3};\n`,
      },
      usage: [{ input: 10, output: 2 }],
    })),
    review: [held('review-0'), held('review-1')],
    qa: [held('qa-0')],
    ...extra,
  });
}

export async function closeChain(h: Harness) {
  for (const writer of writers.filter((item) =>
    codeCalls(h).some((call) => call.cwd === item.cwd),
  )) {
    await writer.proveExit();
  }
  await h.close();
}

export function deliveredFile(h: Harness, unit: string) {
  return readFileSync(join(h.repo, `src/${unit}.ts`), 'utf8');
}
