import { expect, it } from 'vitest';
import { formatRoute, parseRoute } from '../src/shared/lib/nav/route.ts';
import { hasRunEvidence } from '../src/shared/lib/nav/runRoute.ts';

it('preserves the existing tab, author, and exact encoded evidence address on reload', () => {
  const hash =
    '#runs/run%20a/group/code?tab=artifacts&attempt=3&receipt=receipt%3A%2F%2B&author=me';
  const route = parseRoute(hash);
  expect(route).toMatchObject({
    view: 'runs',
    run: 'run a',
    group: 'group',
    step: 'code',
    tab: 'artifacts',
    attempt: 3,
    receipt: 'receipt:/+',
    author: 'me',
  });
  expect(formatRoute(route)).toBe(hash);
});

it('does not reinterpret invalid attempt references as the unspecified latest attempt', () => {
  for (const input of ['0', '1e3', '-1', '9007199254740992', '']) {
    const route = parseRoute(`#runs/run1/login/code?attempt=${input}&receipt=r`);
    expect(route.attempt).toBeNull();
    expect(hasRunEvidence(parseRoute(formatRoute(route)))).toBe(true);
  }
  const old = parseRoute('#runs/run1/login/code?tab=task');
  expect(hasRunEvidence(old)).toBe(false);
  expect(formatRoute(old)).toBe('#runs/run1/login/code?tab=task');
});

it('rejects absent or ambiguous receipt coordinates', () => {
  for (const query of ['receipt=r', 'attempt=1&attempt=2', 'attempt=1&receipt=r&receipt=s']) {
    expect(parseRoute(`#runs/run1/login/code?${query}`).attempt).toBeNull();
  }
});
