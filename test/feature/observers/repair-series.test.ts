import { describe, expect, it } from 'vitest';

import { emptyRepair, type RunRepair } from '../../../src/feature/runs/types/index.ts';
import { attemptsLeft, seriesEnd } from '../../../src/feature/observers/types/repair-series.ts';
import type { ObserverSettings } from '../../../src/feature/observers/types/index.ts';
import type { Incident } from '../../../src/feature/runs/types/index.ts';

function settings(patch: Partial<ObserverSettings> = {}): ObserverSettings {
  return {
    enabled: true,
    workers: 1,
    maxRepairs: 5,
    repairWindowSeconds: 600,
    repairIntervalSeconds: 60,
    projects: [],
    specialist: {},
    ...patch,
  };
}

const INCIDENT: Incident = { key: 'k1', kind: 'failed', group: 'group-1', detail: 'boom' };
const OTHER: Incident = { key: 'k2', kind: 'failed', group: 'group-2', detail: 'boom' };

/** A repair with an open series whose window ends at 10_000 and whose pause is 60 seconds. */
function repair(patch: Partial<RunRepair> = {}): RunRepair {
  return {
    ...emptyRepair(),
    repairs: 2,
    series: { windowAt: 10_000, intervalMs: 60_000, last: INCIDENT },
    ...patch,
  };
}

describe('attemptsLeft', () => {
  it('counts the attempts of the live limit down and never below zero', () => {
    expect(attemptsLeft(repair(), 5)).toBe(3);
    expect(attemptsLeft(repair({ repairs: 5 }), 5)).toBe(0);
    expect(attemptsLeft(repair({ repairs: 7 }), 5)).toBe(0);
  });
});

describe('seriesEnd', () => {
  it.each([5_000, 10_000])('waits for the last admitted repair to report at %i', (now) => {
    const active = repair({ repairs: 5, incident: INCIDENT });
    expect(seriesEnd(active, settings(), now, [INCIDENT], true)).toBeNull();
    expect(seriesEnd({ ...active, incident: null }, settings(), now, [INCIDENT], true)).toBe(true);
  });

  it('gives the task up when the attempts are spent, the incident waits and the observer works', () => {
    expect(seriesEnd(repair({ repairs: 5 }), settings(), 5_000, [INCIDENT], true)).toBe(true);
  });

  it('forgets the series instead when the observer cannot work with the task', () => {
    expect(seriesEnd(repair({ repairs: 5 }), settings(), 5_000, [INCIDENT], false)).toBe(false);
  });

  it('judges the same group stuck, whatever its key', () => {
    // A different incident of another group does not hold the series.
    expect(seriesEnd(repair({ repairs: 5 }), settings(), 5_000, [OTHER], true)).toBeNull();
    const sameGroup: Incident = { ...OTHER, group: 'group-1' };
    expect(seriesEnd(repair({ repairs: 5 }), settings(), 5_000, [sameGroup], true)).toBe(true);
    // The incident the series worked on keeps its place in the list even when taken.
    expect(seriesEnd(repair({ repairs: 5 }), settings(), 5_000, [INCIDENT, OTHER], true)).toBe(
      true,
    );
  });

  it('waits for the window to expire when the incident is gone', () => {
    expect(seriesEnd(repair({ repairs: 5 }), settings(), 5_000, [], true)).toBeNull();
    expect(seriesEnd(repair({ repairs: 5 }), settings(), 9_999, [], true)).toBeNull();
    expect(seriesEnd(repair({ repairs: 5 }), settings(), 10_000, [], true)).toBe(false);
  });

  it('forgets an expired window without a mark, with attempts left', () => {
    expect(seriesEnd(repair(), settings(), 10_000, [INCIDENT], true)).toBe(false);
    expect(seriesEnd(repair(), settings(), 10_001, [INCIDENT], true)).toBe(false);
    expect(seriesEnd(repair(), settings(), 9_999, [INCIDENT], true)).toBeNull();
  });

  it('lets an unspent series go on while its window lasts', () => {
    expect(seriesEnd(repair(), settings(), 5_000, [INCIDENT], true)).toBeNull();
    expect(seriesEnd(repair(), settings(), 5_000, [INCIDENT], false)).toBeNull();
  });

  it('knows no series to end', () => {
    expect(seriesEnd(repair({ series: null }), settings(), 10_000, [INCIDENT], true)).toBeNull();
  });
});
