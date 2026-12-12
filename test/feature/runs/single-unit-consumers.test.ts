import { describe, expect, it } from 'vitest';
import { atReview, finding, group, review, runningAttempt, step } from './review/helpers.ts';
import { verificationScope } from '../../../src/feature/runs/services/verification/context.ts';
import {
  sameVerificationScope,
  type VerificationReceiptV1,
} from '../../../src/feature/runs/types/verification/receipt.ts';
import {
  verificationInputRevisions,
  verificationUnitIsCurrent,
} from '../../../src/feature/runs/types/verification/scope/current.ts';
import { resolveVerificationReport } from '../../../src/feature/runs/types/verification/reports.ts';
import { validateCycleReport } from '../../../src/feature/runs/types/review/reports.ts';
import { projectContinuation } from '../../../src/feature/runs/types/continuation/project.ts';
import { groupView } from '../../../src/presentation/ipc/views/groups.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { freshPending } from '../../../src/feature/runs/types/group.ts';
import { readContinuationReceipt } from '../../../src/feature/runs/services/verification/continuation/receipt.ts';
import { formatGroup } from '../../../src/presentation/format/groups.ts';
import { continuationForAttempt } from '../../../src/feature/runs/types/continuation/delivery.ts';
import { workerHistoryRecords } from '../../../src/feature/runs/types/history/worker-page.ts';
import { continuationRenderRevision } from '../../../src/feature/agents/types/index.ts';
import { temporaryStorage } from '../storage.ts';

function fixture() {
  const state = atReview();
  review(state, [finding()]);
  step(state);
  const current = group(state);
  const attempt = runningAttempt(state);
  const descriptor = {
    v: 1 as const,
    stepId: 'code',
    unitId: 'parser',
    planRevision: 'p7',
    unitRevision: 'u3',
    inputRev: 'i9',
    budgetMs: 10000,
  };
  state.run.singleUnit = descriptor;
  current.singleUnit = {
    ...descriptor,
    spentMs: 2500,
    admissions: [
      {
        admissionId: 'admission-1',
        attemptSeq: attempt.seq,
        generation: attempt.generation,
        elapsedMs: 2500,
        revoked: false,
        exited: false,
        spawned: true,
      },
    ],
  };
  const definition = {
    id: 'test',
    command: 'npm run check',
    scope: 'final' as const,
    source: 'catalog',
    revision: 'definition-2',
    argv: ['npm', 'test'],
    cwd: '.',
  };
  const policy = { v: 1 as const, revision: 'catalog-5', checks: [definition] };
  attempt.input.review!.verification = policy;
  const scope = verificationScope(state, current, attempt);
  const receipt = passedReceipt(scope, definition);
  const context = {
    policy,
    scope,
    receipts: [receipt],
    current: { receipt: receipt.before },
    intactLogRefs: ['log'],
  };
  const implementation = {
    files: ['parser.ts'],
    resolutions: [{ id: 'R1', change: 'fixed', tests: 'covered' }],
    checks: [{ receiptId: 'receipt' }],
  };
  return { state, current, attempt, scope, receipt, context, implementation };
}

function passedReceipt(
  scope: ReturnType<typeof verificationScope>,
  definition: { source: string; revision: string; argv: string[] },
): VerificationReceiptV1 {
  const fingerprint = {
    schemaVersion: 1 as const,
    keyVersion: 'key',
    digest: 'digest',
    complete: true,
    isolation: 'exclusive' as const,
    reasons: [],
  };
  return {
    ...scope,
    v: 1,
    id: 'receipt',
    checkId: 'test',
    definition: {
      source: definition.source,
      revision: definition.revision,
    },
    argv: definition.argv,
    cwd: '.',
    resolvedCwd: '/worktree',
    before: fingerprint,
    startedAt: 1,
    logRef: 'log',
    provenance: { channel: 'daemon', invocationId: 'invocation', eventId: 'start' },
    status: 'passed',
    completion: {
      eventId: 'exit',
      endedAt: 2,
      exitCode: 0,
      signal: null,
      timedOut: false,
      cancelled: false,
      after: fingerprint,
      logRef: 'log',
      logDigest: 'sealed',
      logComplete: true,
    },
  };
}

describe('single-unit consumer identities', () => {
  it('keeps catalogue, definition, plan, unit and input revisions independent', () => {
    const { state, current, attempt, scope, receipt, context, implementation } = fixture();
    expect(scope).toMatchObject({
      stepId: 'code',
      unitId: 'parser',
      revision: 'catalog-5',
      planRevision: 'p7',
      unitRevision: 'u3',
      inputRev: 'i9',
    });
    expect(receipt.definition.revision).toBe('definition-2');
    expect(verificationInputRevisions(scope)).toEqual({
      checkCatalogRevision: 'catalog-5',
      planRevision: 'p7',
      unitRevision: 'u3',
      inputRev: 'i9',
    });
    expect(
      resolveVerificationReport(implementation, ['npm run check'], context).problem,
    ).toBeNull();
    expect(
      validateCycleReport(
        current,
        attempt,
        { verdict: 'done', summary: 'done', feedback: null, implementation },
        context,
      ),
    ).toBeNull();
    const { completion: _completion, status: _status, ...start } = receipt;
    expect(() => transition(state, { kind: 'verification_started', start }, 3)).not.toThrow();
  });

  it.each(['unitId', 'revision', 'planRevision', 'unitRevision', 'inputRev'] as const)(
    'rejects a receipt or observation with changed %s',
    (field) => {
      const { state, current, attempt, receipt, scope, context, implementation } = fixture();
      const stale = { ...receipt, [field]: 'obsolete' };
      expect(sameVerificationScope(scope, stale)).toBe(false);
      context.receipts = [stale];
      expect(resolveVerificationReport(implementation, ['npm run check'], context).problem).toMatch(
        /stale/,
      );
      expect(
        validateCycleReport(
          current,
          attempt,
          {
            verdict: 'done',
            summary: 'done',
            feedback: null,
            implementation,
          },
          { ...context, scope: { ...scope, [field]: 'obsolete' } },
        ),
      ).toMatch(/another attempt/);
      const { completion: _completion, status: _status, ...start } = stale;
      expect(() => transition(state, { kind: 'verification_started', start }, 3)).toThrow(/fence/);
    },
  );

  it('does not accept legacy receipts as evidence for an accepted plan', () => {
    const { context, implementation, receipt } = fixture();
    delete receipt.planRevision;
    delete receipt.unitRevision;
    expect(resolveVerificationReport(implementation, ['npm run check'], context).problem).toMatch(
      /stale/,
    );
  });

  it('preserves legacy scope and input binding without opt-in', () => {
    const { state, current, attempt } = fixture();
    delete state.run.singleUnit;
    delete current.singleUnit;
    const scope = verificationScope(state, current, attempt);
    expect(scope.unitId).toBe(attempt.stepId);
    expect(scope.planRevision).toBeUndefined();
    expect(scope.unitRevision).toBeUndefined();
    expect(verificationInputRevisions(scope)).toEqual({
      checkCatalogRevision: 'catalog-5',
      planRevision: JSON.stringify(attempt.input.review!.revision),
    });
  });
});

describe('single-unit saved projections', () => {
  it.each([false, true])(
    'reconstructs an issued cursor after live budget and owner changes, restored=%s',
    (restored) => {
      const { state, current, attempt } = fixture();
      attempt.input.continuationEnvelope = projectContinuation(
        state.run,
        current,
        freshPending(attempt.stepIndex),
        attempt.input,
        attempt.input.prompt,
        () => '',
      );
      const issued = continuationForAttempt(state, current, attempt)!;
      attempt.input.continuationEnvelope = issued;
      const revision = continuationRenderRevision(issued);
      const cursorIndex = issued.records.findIndex((record) => record.kind === 'cursor');
      const cursorText = JSON.stringify(issued.records[cursorIndex]!.value);
      current.singleUnit!.spentMs = 4000;
      const owner = current.singleUnit!.admissions[0]!;
      owner.elapsedMs = 4000;
      owner.revoked = true;
      owner.exited = true;
      current.singleUnit!.admissions.push({
        ...owner,
        admissionId: 'next-admission',
        attemptSeq: attempt.seq + 1,
        elapsedMs: 0,
        revoked: false,
        exited: false,
      });
      const store = restored ? temporaryStorage() : undefined;
      try {
        store?.runs.saveRun(state);
        const loaded = store?.runs.loadRun(state.run.id) ?? state;
        const loadedGroup = group(loaded);
        const loadedAttempt = loadedGroup.attempts.find((item) => item.seq === attempt.seq)!;
        if (restored) expect(loadedAttempt.input.continuationEnvelope!.records).toEqual([]);
        const rebuilt = continuationForAttempt(loaded, loadedGroup, loadedAttempt)!;
        expect(continuationRenderRevision(rebuilt)).toEqual(revision);
        expect(JSON.stringify(rebuilt.records[cursorIndex]!.value)).toBe(cursorText);
        const source = workerHistoryRecords(loaded, loadedGroup.slug).find(
          (record) =>
            record.kind === 'continuation' &&
            record.seq === attempt.seq &&
            record.index === cursorIndex,
        )!;
        expect(source.text).toBe(cursorText);
        expect(source.continuation!.renderRevision).toEqual(revision);
        expect(groupView(loaded, loadedGroup, '/worktree', null, 10).singleUnit).toMatchObject({
          spentMs: 4000,
          remainingMs: 6000,
          owner: { admissionId: 'next-admission' },
        });
      } finally {
        store?.database.close();
      }
    },
  );

  it.each([false, true])(
    'reads saved receipt revisions without live substitution, legacy=%s',
    (legacy) => {
      const { state, current, receipt } = fixture();
      if (legacy) {
        delete receipt.planRevision;
        delete receipt.unitRevision;
      }
      state.verificationReceipts = [receipt];
      current.singleUnit!.planRevision = 'new-plan';
      current.singleUnit!.unitRevision = 'new-unit';
      const record = workerHistoryRecords(state, current.slug).find(
        (item) => item.kind === 'receipt',
      )!;
      const value = JSON.parse(record.text);
      expect(value).toMatchObject({ revision: 'catalog-5', inputRev: 'i9', unitId: 'parser' });
      if (legacy) {
        expect(value).not.toHaveProperty('planRevision');
        expect(value).not.toHaveProperty('unitRevision');
      } else {
        expect(value).toMatchObject({ planRevision: 'p7', unitRevision: 'u3' });
      }
    },
  );

  it('retains independent receipt revisions on continuation reads without claiming freshness', async () => {
    const { current, receipt } = fixture();
    const fact = await readContinuationReceipt(receipt, undefined, undefined, 'system');
    expect(fact.scope).toMatchObject({
      revision: 'catalog-5',
      planRevision: 'p7',
      unitRevision: 'u3',
      inputRev: 'i9',
    });
    expect(fact.freshness.status).toBe('unknown');
    expect(verificationUnitIsCurrent(current, receipt)).toBe(true);
    expect(verificationUnitIsCurrent(current, { ...receipt, planRevision: 'old-plan' })).toBe(
      false,
    );
  });
  it.each([false, true])('reads accepted identity before any receipt, restored=%s', (restored) => {
    const source = fixture();
    const state = restored ? structuredClone(source.state) : source.state;
    const current = group(state);
    const attempt = runningAttempt(state);
    expect(state.verificationReceipts ?? []).toEqual([]);
    const view = groupView(state, current, '/worktree', null, 10);
    expect(view.singleUnit).toMatchObject({
      unitId: 'parser',
      planRevision: 'p7',
      unitRevision: 'u3',
      inputRev: 'i9',
      limitMs: 10000,
      spentMs: 2500,
      remainingMs: 7500,
    });
    const envelope = projectContinuation(
      state.run,
      current,
      freshPending(0),
      attempt.input,
      '',
      () => '',
    );
    expect(envelope.records.find((record) => record.kind === 'cursor')!.value).toMatchObject({
      currentUnit: 'parser',
      planRevision: 'p7',
      unitRevision: 'u3',
      inputRev: 'i9',
      nextUnfinished: null,
      singleUnit: view.singleUnit,
    });
    expect(JSON.stringify(view.singleUnit)).not.toMatch(/token|secret|keyVersion|digest|elapsedMs/);
    expect(formatGroup(view, undefined, true)).toContain(
      `singleUnit: ${JSON.stringify(view.singleUnit)}`,
    );
  });

  it('omits the new projection for legacy groups and never borrows a neighbouring assignment', () => {
    const { state, current, attempt } = fixture();
    const neighbour = structuredClone(current);
    neighbour.slug = 'neighbour';
    delete neighbour.singleUnit;
    expect(groupView(state, neighbour, '/other', null, 10)).not.toHaveProperty('singleUnit');
    const envelope = projectContinuation(
      state.run,
      neighbour,
      freshPending(0),
      attempt.input,
      '',
      () => '',
    );
    expect(envelope.records.find((record) => record.kind === 'cursor')!.value).toMatchObject({
      currentUnit: null,
      planRevision: null,
      unitRevision: null,
    });
    expect(envelope.provenance).not.toHaveProperty('cursor');
  });
});
