import { describe, expect, it } from 'vitest';
import { RunReads } from '../../../../src/feature/runs/services/reads.ts';
import { Snapshots } from '../../../../src/presentation/ipc/snapshots.ts';
import { workerFixture } from './worker-fixture.ts';

describe('single-unit worker read visibility', () => {
  it('preserves legacy neighbour overviews without exposing another run/group unit area', () => {
    const h = workerFixture();
    const neighbour = structuredClone(h.group);
    neighbour.slug = 'neighbour';
    neighbour.title = 'Neighbour title';
    neighbour.task = 'Shared legacy task';
    neighbour.singleUnit!.unitId = 'private-neighbour-unit';
    neighbour.singleUnit!.inputRev = 'private-neighbour-input';
    h.state.groups.push(neighbour);
    const otherRun = structuredClone(h.state);
    otherRun.run.id = 'otherrun0001';
    otherRun.groups[0]!.singleUnit!.unitId = 'private-other-run-unit';
    const reads = new RunReads({
      states: {
        lookup: () => h.state,
        get: (id: string) => (id === otherRun.run.id ? otherRun : h.state),
      },
      effects: {
        ...h.dependencies.effects,
        logPath: () => '/nonexistent-worker-unit-log',
        worktreePath: () => '/worktree',
      },
      agents: {},
    } as never);
    const snapshots = new Snapshots({
      now: () => 4000,
      delivery: { diffs: { ensure() {}, diffOf: () => null } },
      runs: { engine: { waitOf: () => null } },
    } as never);
    const readView = (run: string, group: string) => {
      const read = reads.forWorker({ token: 'live-token', run, group });
      return { read, view: snapshots.group(read.group!) };
    };
    const own = readView(h.state.run.id, h.group.slug);
    expect(own.view.singleUnit).toMatchObject({ unitId: 'parser', inputRev: 'i9' });
    const nearby = readView(h.state.run.id, neighbour.slug);
    expect(nearby.read.tasks).toContainEqual({
      slug: neighbour.slug,
      title: neighbour.title,
      task: neighbour.task,
    });
    expect(nearby.view).toMatchObject({
      slug: neighbour.slug,
      title: neighbour.title,
      task: neighbour.task,
    });
    expect(nearby.view.attempts).toHaveLength(neighbour.attempts.length);
    expect(nearby.view).not.toHaveProperty('singleUnit');
    expect(JSON.stringify(nearby.view)).not.toMatch(
      /private-neighbour-unit|private-neighbour-input/,
    );
    expect(readView(otherRun.run.id, h.group.slug).view).not.toHaveProperty('singleUnit');
    // Host reads are unchanged; filtering a worker response never mutates daemon state.
    expect(snapshots.group(reads.group(h.state.run.id, neighbour.slug)).singleUnit).toMatchObject({
      unitId: 'private-neighbour-unit',
      inputRev: 'private-neighbour-input',
    });
    expect(neighbour.singleUnit!.unitId).toBe('private-neighbour-unit');
    expect(() =>
      reads.historyForWorker({
        token: 'live-token',
        run: h.state.run.id,
        group: neighbour.slug,
      }),
    ).toThrow(/restricted to the worker run\/group/);
  });
});
