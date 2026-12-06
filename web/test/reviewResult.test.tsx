// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { ReviewResult } from '../src/features/runs/group/ReviewResult.tsx';
import { cleanup, render, screen } from './render.tsx';
import { groupView } from './fixtures.ts';

afterEach(cleanup);

describe('review check results', () => {
  it('preserves legacy text checks', () => {
    const attempt = groupView().attempts[0]!;
    attempt.implementation = {
      files: ['file.ts'],
      resolutions: [],
      checks: [{ command: 'npm test', result: 'passed', evidence: 'legacy evidence' }],
    };
    render(<ReviewResult attempt={attempt} />);
    expect(screen.getByText('npm test')).toBeTruthy();
    expect(screen.getByText(/Passed: legacy evidence/)).toBeTruthy();
    expect(screen.queryByText(/Freshness unknown/)).toBeNull();
  });

  it('shows unresolved receipt IDs as unknown, never undefined or claimed success', () => {
    const attempt = groupView().attempts[0]!;
    attempt.implementation = {
      files: [],
      resolutions: [],
      checks: [{ receiptId: 'receipt-unresolved' }],
    };
    const before = structuredClone(attempt);
    const { container } = render(<ReviewResult attempt={attempt} />);
    expect(screen.getByText('receipt-unresolved')).toBeTruthy();
    expect(screen.getByText(/Freshness unknown/)).toBeTruthy();
    expect(container.textContent).not.toMatch(/undefined|Passed|passed/);
    expect(attempt).toEqual(before);
  });

  it.each(['passed', 'failed', 'running', 'interrupted', 'unknown'] as const)(
    'labels projected %s as historical and current freshness unknown',
    (result) => {
      const attempt = groupView().attempts[0]!;
      attempt.implementation = {
        files: [],
        resolutions: [],
        checks: [{ receiptId: 'receipt-history' }],
      };
      attempt.resolvedChecks = [
        {
          receiptId: 'receipt-history',
          command: 'npm test',
          result,
          evidence: 'Historical receipt evidence',
          freshness: 'unknown',
          log: {
            logRef: 'fixture-log',
            scope: {
              runId: 'fixture-run',
              groupId: 'fixture-group',
              stepId: 'code',
              unitId: 'code',
              attemptSeq: 1,
              generation: null,
              invocationId: 'fixture-invocation',
            },
          },
        },
      ];
      const before = structuredClone(attempt);
      const { container } = render(<ReviewResult attempt={attempt} />);
      expect(screen.getByText('receipt-history')).toBeTruthy();
      expect(screen.getByText('npm test')).toBeTruthy();
      expect(screen.getByText(/Historical outcome/)).toBeTruthy();
      expect(screen.getByText(result)).toBeTruthy();
      expect(
        screen.getByText(
          /Freshness unknown: current inputs and log integrity have not been checked/,
        ),
      ).toBeTruthy();
      expect(container.textContent).not.toMatch(/undefined|Passed:/);
      expect(attempt).toEqual(before);
    },
  );
});
