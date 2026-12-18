import type { RunState, Attempt, Group } from '../../src/feature/runs/types/index.ts';
import { singleUnitScope } from '../../src/feature/runs/types/index.ts';
import type { executionFixture } from './managed-checks-execution.ts';
import { value, type Worker } from './managed-checks-helpers.ts';
import { until } from './harness.ts';

export const progressViewports = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

/** Trigger a real repeated-error classification through three independent managed checks. */
export async function failThreeChecks(
  f: Awaited<ReturnType<typeof executionFixture>>,
  client: Worker,
  state: RunState,
  group: Group,
  attempt: Attempt,
) {
  let previousId: string | undefined;
  for (let index = 0; index < 3; index++) {
    const request: { receiptId: string } = value(
      await client.call('request', {
        checkId: 'gate',
        singleUnit: singleUnitScope(state, group, attempt),
        ...(previousId
          ? { rerun: { previousId, reason: 'Independently confirm the failure' } }
          : {}),
      }),
    );
    previousId = request.receiptId;
    await until('controlled check started', () => f.starts === index + 1);
    await f.finish(index, 1, {
      parser: 'aip-check-v1',
      checkId: 'gate',
      testId: 'parser.value',
      causeClass: 'assertion',
      causeCode: 'unexpected_value',
    });
    await until(
      'failed receipt and executor release',
      () => state.verificationReceipts?.[index]?.status === 'failed' && f.releases === index + 1,
    );
  }
}
