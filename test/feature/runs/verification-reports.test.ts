import { describe, expect, it } from 'vitest';
import {
  resolveVerificationReport,
  type VerificationReportContext,
} from '../../../src/feature/runs/types/verification/reports.ts';
import type { VerificationReceiptV1 } from '../../../src/feature/runs/types/verification/receipt.ts';
import { validateReviewData } from '../../../src/feature/agents/types/review/validate.ts';
import { implementationReportSchema } from '../../../src/presentation/ipc/contract/review/schemas.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { atReview, finding, review, runningAttempt, step } from './review/helpers.ts';
import { attemptView } from '../../../src/presentation/ipc/views/groups.ts';
import { verificationReceiptFreshness } from '../../../src/feature/runs/types/verification/freshness.ts';

function fixture() {
  const fingerprint = {
    schemaVersion: 1 as const,
    keyVersion: 'private-v1',
    digest: 'opaque',
    complete: true,
    isolation: 'exclusive' as const,
    reasons: [],
  };
  const scope = {
    runId: 'run',
    groupId: 'group',
    stepId: 'implement',
    unitId: 'unit',
    attemptSeq: 2,
    generation: 1,
    revision: 'plan-v1',
    inputRev: 'head-v1',
  };
  const checks = ['test', 'lint'].map((id) => ({
    id,
    command: `npm ${id}`,
    scope: 'final' as const,
    source: 'catalog',
    revision: 'v1',
    argv: ['npm', id],
    cwd: '/worktree',
  }));
  const receipts: VerificationReceiptV1[] = checks.map((check) => ({
    ...scope,
    v: 1,
    id: `receipt-${check.id}`,
    scope: 'final',
    checkId: check.id,
    definition: { source: check.source, revision: check.revision },
    argv: check.argv,
    cwd: check.cwd,
    resolvedCwd: check.cwd,
    before: fingerprint,
    logRef: `log-${check.id}`,
    startedAt: 1,
    provenance: { channel: 'daemon', invocationId: check.id, eventId: `start-${check.id}` },
    status: 'passed',
    completion: {
      eventId: `end-${check.id}`,
      endedAt: 2,
      exitCode: 0,
      signal: null,
      timedOut: false,
      cancelled: false,
      after: fingerprint,
      logRef: `log-${check.id}`,
      logDigest: `digest-${check.id}`,
      logComplete: true,
    },
  }));
  const context: VerificationReportContext = {
    policy: { v: 1, revision: 'catalog-v1', checks },
    scope,
    receipts,
    current: Object.fromEntries(receipts.map((receipt) => [receipt.id, fingerprint])),
    intactLogRefs: ['log-test', 'log-lint'],
  };
  const implementation = {
    files: ['src/file.ts'],
    resolutions: [{ id: 'finding', change: 'fixed', tests: 'covered' }],
    checks: receipts.map((receipt) => ({ receiptId: receipt.id })),
  };
  const required = checks.map((check) => check.command);
  return { context, implementation, required };
}

describe('verification report references', () => {
  it.each(['running', 'failed', 'passed'] as const)(
    'rejects an older success after a same-input rerun is %s',
    (status) => {
      const { context, implementation, required } = fixture();
      const receipt = context.receipts[0]!;
      receipt.managed = { key: 'same-inputs', ordinal: 1, deadline: 100 };
      const successor = structuredClone(receipt);
      successor.id = 'rerun';
      successor.status = status;
      successor.managed = {
        key: 'same-inputs',
        ordinal: 2,
        deadline: 200,
        rerun: { previousId: receipt.id, reason: 'Recheck intermittent result' },
      };
      context.receipts = [...context.receipts, successor];
      expect(resolveVerificationReport(implementation, required, context).problem).toMatch(
        /superseded/,
      );
      expect(receipt.status).toBe('passed');
      if (status === 'passed') {
        implementation.checks[0] = { receiptId: successor.id };
        context.current = { ...context.current, [successor.id]: successor.before };
        expect(resolveVerificationReport(implementation, required, context).problem).toBeNull();
      }
    },
  );
  it('rejects two different receipt IDs claiming the same approved check', () => {
    const { context, implementation, required } = fixture();
    const duplicate = { ...structuredClone(context.receipts[0]!), id: 'another-receipt' };
    context.receipts = [...context.receipts, duplicate];
    context.current = { ...context.current, [duplicate.id]: duplicate.before };
    implementation.checks.push({ receiptId: duplicate.id });
    expect(resolveVerificationReport(implementation, required, context).problem).toMatch(
      /duplicate verification check ID/,
    );
  });
  it.each([
    { exitCode: 1 },
    { exitCode: null },
    { cancelled: true },
    { cancelled: null },
    { timedOut: true },
    { timedOut: null },
    { signal: 'SIGTERM' },
    { endedAt: 0 },
    { endedAt: Number.NaN },
    { after: null },
    { logDigest: null },
    { logDigest: '' },
    { logComplete: false },
    { logRef: null },
  ])('never trusts cached passed with contradictory/partial completion %j', (patch) => {
    const { context, implementation, required } = fixture();
    const receipt = context.receipts[0]!;
    Object.assign(receipt.completion!, patch);
    expect(resolveVerificationReport(implementation, required, context).problem).not.toBeNull();
    expect(
      verificationReceiptFreshness(receipt, context.current[receipt.id], context.intactLogRefs)
        .status,
    ).not.toBe('fresh');
    expect(receipt.status).toBe('passed');
  });
  it('separates historical outcome from per-use freshness and reasons without mutating receipt', () => {
    const { context } = fixture();
    const receipt = context.receipts[0]!;
    const before = structuredClone(receipt);
    expect(verificationReceiptFreshness(receipt, receipt.before, context.intactLogRefs)).toEqual({
      status: 'fresh',
      reasons: [],
    });
    expect(
      verificationReceiptFreshness(
        receipt,
        { ...receipt.before, digest: 'edited' },
        context.intactLogRefs,
      ),
    ).toEqual({ status: 'stale', reasons: ['inputs-changed'] });
    expect(verificationReceiptFreshness(receipt, undefined, context.intactLogRefs)).toEqual({
      status: 'unknown',
      reasons: ['current-inputs-unknown'],
    });
    expect(verificationReceiptFreshness(receipt, receipt.before, [])).toEqual({
      status: 'unknown',
      reasons: ['log-unverified'],
    });
    expect(receipt).toEqual(before);
  });
  it.each(['missing', 'drift'] as const)(
    'rechecks %s daemon facts at commit acknowledgement',
    (fault) => {
      const state = atReview();
      review(state, [finding()]);
      step(state);
      const attempt = runningAttempt(state);
      const { context, implementation, required } = fixture();
      Object.assign(context.scope, {
        revision: context.policy.revision,
        unitId: attempt.stepId,
        runId: attempt.input.review!.revision!.run,
        groupId: 'group-1',
        stepId: attempt.stepId,
        attemptSeq: attempt.seq,
        generation: attempt.generation,
        inputRev: JSON.stringify(attempt.input.review!.revision),
      });
      for (const receipt of context.receipts) Object.assign(receipt, context.scope);
      attempt.input.review!.verification = context.policy;
      attempt.input.review!.requiredChecks = required;
      implementation.resolutions[0]!.id = 'R1';
      const report = { verdict: 'done' as const, summary: 'fixed', feedback: null, implementation };
      const event = { kind: 'report' as const, group: 'group-1', seq: attempt.seq, report };
      expect(() => transition(state, event, 2000)).toThrow(/current daemon verification facts/);
      transition(state, event, 2000, context);
      state.verificationReceipts = structuredClone([...context.receipts]);
      // The history view is deliberately not a fresh verification context.
      const frozen = structuredClone(attempt.report!.implementation);
      const view = attemptView(state, state.groups[0]!, attempt, 2000);
      expect(view.implementation).toEqual(frozen);
      expect(
        view.resolvedChecks?.map((check) => [check.command, check.result, check.freshness]),
      ).toEqual(required.map((command) => [command, 'passed', 'unknown']));
      expect(attempt.report!.implementation).toEqual(frozen);
      const effects = transition(
        state,
        {
          kind: 'attempt_exited',
          group: 'group-1',
          seq: attempt.seq,
          exit: { sessionId: 'session', usage: null, failure: null, outsideChanges: [] },
        },
        2001,
        context,
      );
      expect(effects.some((effect) => effect.kind === 'commit')).toBe(true);
      context.current =
        fault === 'missing'
          ? {}
          : Object.fromEntries(
              context.receipts.map((receipt) => [
                receipt.id,
                { ...receipt.before, digest: 'post-stage-edit' },
              ]),
            );
      transition(
        state,
        { kind: 'commit_succeeded', group: 'group-1', seq: attempt.seq },
        2002,
        context,
      );
      expect(attempt.report?.handoff).not.toBe('accepted');
      expect(attempt.report?.handoff).not.toBe('committing');
      expect(attempt.status).toBe('failed');
      expect(attempt.reason).toEqual({
        kind: 'git',
        message: expect.stringContaining(fault === 'missing' ? 'unknown' : 'stale'),
      });
      expect(state.groups[0]!.status).toBe('failed');
    },
  );
  it('projects a full fresh set without changing files, resolutions or references', () => {
    const { context, implementation, required } = fixture();
    const before = structuredClone(implementation);
    const result = resolveVerificationReport(implementation, required, context);
    expect(result.problem).toBeNull();
    expect(result.checks).toEqual(
      required.map((command, i) => ({
        command,
        result: 'passed',
        evidence: `Verification receipt ${implementation.checks[i]!.receiptId}; log ${context.intactLogRefs[i]}`,
      })),
    );
    expect(implementation).toEqual(before);
  });
  it.each([
    'runId',
    'groupId',
    'stepId',
    'unitId',
    'attemptSeq',
    'generation',
    'revision',
    'inputRev',
  ] as const)('rejects foreign/old %s', (key) => {
    const { context, implementation, required } = fixture();
    Object.assign(context.receipts[0]!, {
      [key]: typeof context.scope[key] === 'number' ? 99 : 'foreign',
    });
    expect(resolveVerificationReport(implementation, required, context).problem).toMatch(/scope/);
  });
  it.each([
    'missing',
    'duplicate',
    'target',
    'definition',
    'argv',
    'log',
    'edit',
    'unknown',
    'foreign-log',
    'untrusted',
  ] as const)('rejects %s proof', (fault) => {
    const { context, implementation, required } = fixture();
    const receipt = context.receipts[0]!;
    if (fault === 'missing') implementation.checks.pop();
    if (fault === 'duplicate') implementation.checks.push(implementation.checks[0]!);
    if (fault === 'target') receipt.scope = 'target';
    if (fault === 'definition') receipt.definition.revision = 'old';
    if (fault === 'argv') receipt.argv = ['npm', 'other'];
    if (fault === 'log') context.intactLogRefs = [];
    if (fault === 'foreign-log') receipt.logRef = 'another-log';
    if (fault === 'untrusted') Object.assign(receipt.provenance, { channel: 'worker' });
    if (fault === 'edit')
      context.current = {
        ...context.current,
        [receipt.id]: { ...receipt.before, digest: 'post-check-edit' },
      };
    if (fault === 'unknown') context.current = {};
    expect(resolveVerificationReport(implementation, required, context).problem).not.toBeNull();
    expect(receipt.status).toBe('passed');
  });
  it('cannot use text as proof, while legacy shape validation remains unchanged', () => {
    const { context, required } = fixture();
    const implementation = {
      files: [],
      resolutions: [],
      checks: [{ command: required[0]!, result: 'passed' as const, evidence: 'model says passed' }],
    };
    expect(validateReviewData({ implementation })).toBeNull();
    expect(resolveVerificationReport(implementation, required, context).problem).toMatch(
      /references/,
    );
  });
  it('accepts bounded refs at IPC/MCP and pure shape boundaries, rejects fabricated fields and duplicate IDs', () => {
    const { implementation } = fixture();
    expect(validateReviewData({ implementation })).toBeNull();
    expect(implementationReportSchema.safeParse(implementation).success).toBe(true);
    const mixed = {
      ...implementation,
      checks: [{ receiptId: 'receipt', result: 'passed', evidence: 'fake' }],
    };
    expect(implementationReportSchema.safeParse(mixed).success).toBe(false);
    expect(validateReviewData({ implementation: mixed as never })).not.toBeNull();
    implementation.checks.push(implementation.checks[0]!);
    expect(validateReviewData({ implementation })).toMatch(/duplicate/);
  });
});
