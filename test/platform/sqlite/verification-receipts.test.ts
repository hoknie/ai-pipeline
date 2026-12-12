import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS } from '../../../src/platform/sqlite/migrations.ts';
import { VERIFICATION_RECEIPTS_MIGRATION } from '../../../src/platform/sqlite/migrations/verification-receipts.ts';
import { openStorage, dropSingleUnitColumns } from '../../feature/storage.ts';
import { run, step, runningAttempt } from '../../feature/runs/helpers.ts';
import { observation } from '../../feature/runs/verification/helpers.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';

describe('verification receipts additive migration', () => {
  it('reopens canonical receipt scope and frozen policy without adopting changed executor config', () => {
    const directory = mkdtempSync(join(tmpdir(), 'aip-receipt-reopen-'));
    const path = join(directory, 'state.db');
    let storage = openStorage(path);
    try {
      const { state, start, completion, attempt } = observation();
      state.run.verificationPolicy = {
        v: 1,
        pipelines: {
          feature: {
            review: {
              requiredChecks: ['npm test'],
              policy: structuredClone(attempt.input.review!.verification!),
            },
          },
        },
      };
      transition(state, { kind: 'verification_started', start }, 1600);
      transition(
        state,
        { kind: 'verification_finished', id: start.id, scope: start, completion },
        1700,
      );
      storage.runs.saveRun(state);
      const frozen = structuredClone(state.run.verificationPolicy);
      state.run.verificationPolicy.pipelines.feature!.review!.policy.revision = 'mutated';
      storage.runs.saveRun(state);
      storage.database.close();
      storage = openStorage(path);
      const loaded = storage.runs.loadRun(state.run.id)!;
      expect(loaded.verificationReceipts).toEqual(state.verificationReceipts);
      expect(loaded.run.verificationPolicy).toEqual(frozen);
      expect(loaded.verificationReceipts![0]!.generation).toBe(attempt.generation);
      expect(loaded.verificationReceipts![0]!.status).toBe('passed');
    } finally {
      storage.database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('does not reinterpret an active legacy snapshot or its model-reported success', () => {
    const directory = mkdtempSync(join(tmpdir(), 'aip-receipt-migration-'));
    const path = join(directory, 'state.db');
    let storage = openStorage(path);
    try {
      const state = run(1);
      step(state);
      const attempt = runningAttempt(state);
      attempt.report = {
        verdict: 'done',
        summary: 'legacy',
        feedback: null,
        implementation: {
          files: [],
          resolutions: [],
          checks: [{ command: 'npm test', result: 'passed', evidence: 'model says success' }],
        },
      };
      storage.runs.saveRun(state);
      storage.database.exec('DROP TABLE verification_receipts');
      dropSingleUnitColumns(storage.database.connection);
      storage.database.exec('ALTER TABLE runs DROP COLUMN verification_policy_json');
      storage.database.exec('ALTER TABLE runs DROP COLUMN continuation_envelope_json');
      storage.database.exec(
        `PRAGMA user_version = ${MIGRATIONS.indexOf(VERIFICATION_RECEIPTS_MIGRATION)}`,
      );
      storage.database.close();
      storage = openStorage(path);
      const loaded = storage.runs.loadRun(state.run.id)!;
      expect(loaded.run.config).toEqual(state.run.config);
      expect(loaded.groups[0]!.attempts[0]!.report).toEqual(attempt.report);
      expect(loaded.verificationReceipts).toBeUndefined();
      expect(
        storage.database.prepare('SELECT count(*) AS n FROM verification_receipts').get(),
      ).toEqual({ n: 0 });
      storage.database.close();
      storage = openStorage(path);
      expect(storage.runs.loadRun(state.run.id)!.groups[0]!.attempts[0]!.report).toEqual(
        attempt.report,
      );
    } finally {
      storage.database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
