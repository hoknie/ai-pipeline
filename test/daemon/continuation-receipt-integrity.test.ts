import { describe, expect, it } from 'vitest';
import { readContinuationReceipt } from '../../src/feature/runs/services/verification/continuation/receipt.ts';
import type { VerificationLogsPort } from '../../src/feature/runs/ports/index.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation, worker, type Worker } from './managed-checks-helpers.ts';
import { until } from './harness.ts';

describe('continuation receipt log binding', () => {
  it.each(['receipt', 'metadata'] as const)(
    'does not project log bytes when %s has a digest mismatch',
    async (mode) => {
      const fixture = await executionFixture();
      const { h } = fixture;
      let client: Worker | undefined;
      try {
        const { state, token } = await heldImplementation(h);
        client = await worker(h, token);
        await client.call('request', { checkId: 'gate' });
        await fixture.finish(0, 0);
        await until('sealed receipt', () => Boolean(state.verificationReceipts?.[0]?.completion));
        const original = state.verificationReceipts![0]!;
        const receipt = {
          ...original,
          completion: {
            ...original.completion!,
            logDigest:
              mode === 'receipt'
                ? 'a different durable descriptor digest'
                : original.completion!.logDigest,
          },
        };
        let pageReads = 0;
        const logs: VerificationLogsPort = new Proxy(
          h.running.application.services.verificationLogs,
          {
            get(target, key) {
              if (key === 'page')
                return async (...args: Parameters<VerificationLogsPort['page']>) => {
                  pageReads += 1;
                  return target.page(...args);
                };
              if (key === 'metadata' && mode === 'metadata')
                return async (...args: Parameters<VerificationLogsPort['metadata']>) => ({
                  ...(await target.metadata(...args)),
                  losses: ['overflow'],
                });
              const member = Reflect.get(target, key);
              return typeof member === 'function' ? member.bind(target) : member;
            },
          },
        );
        const result = await readContinuationReceipt(
          receipt,
          original.completion!.after!,
          logs,
          'system',
        );
        expect(result).toMatchObject({
          outcome: 'passed',
          exitCode: 0,
          freshness: { status: 'unknown', reasons: ['log-unverified'] },
          summary: '',
          outputAvailable: false,
          logs: [],
          losses: ['integrity-unavailable'],
        });
        expect(pageReads).toBe(0);
        expect(fixture.starts).toBe(1);
      } finally {
        await client?.close();
        await h.close();
      }
    },
    30_000,
  );
});
