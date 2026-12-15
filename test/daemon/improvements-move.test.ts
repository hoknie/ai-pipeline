import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { terminalFacts } from '../../src/app/improvements/history.ts';
import { harness, startRun, type Harness } from './harness.ts';

let current: Harness | undefined;
afterEach(async () => {
  await current?.close();
  current = undefined;
});

it('reconciles old evidence and a new independent root after repository_move and restart', async () => {
  const h = (current = await harness(undefined, { EXPERIMENTAL_IMPROVEMENTS: '1' }));
  await h.call('repository_add', { path: h.repo });
  h.script({ review: [{ verdict: 'rejected', feedback: 'retry' }, {}] });
  const first = await startRun(h, { repository: h.repo, pipeline: 'feature', task: 'old' });
  await h.waitFor(first.runId, (run) => run.finished);
  const app = h.running.application;
  const old = terminalFacts(app.services.runs.states.get(first.runId));
  expect(old).not.toHaveLength(0);
  app.services.improvements.detection.recordTerminal({
    stream: `reconcile:${h.repo}:feature`,
    watermark: 1,
    facts: old,
  });
  const target = join(dirname(h.repo), 'moved');
  execFileSync('cp', ['-R', h.repo, target]);
  await h.call('repository_move', { path: h.repo, to: target });
  await h.restart();
  const services = h.running.application.services;
  const detection = services.improvements.detection;
  expect(detection.watermark(`reconcile:${target}:feature`)).toBe(1);
  expect(detection.watermark(`reconcile:${h.repo}:feature`)).toBeUndefined();
  const replay = terminalFacts(services.runs.states.get(first.runId));
  expect(replay).toEqual(old.map((fact) => ({ ...fact, repository: target })));
  expect(
    detection.recordTerminal({ stream: `reconcile:${target}:feature`, watermark: 2, facts: replay })
      .inserted,
  ).toBe(0);
  h.script({ review: [{ verdict: 'rejected', feedback: 'retry' }, {}] });
  const second = await startRun(h, { repository: target, pipeline: 'feature', task: 'new' });
  await h.waitFor(second.runId, (run) => run.finished);
  const fresh = terminalFacts(services.runs.states.get(second.runId));
  detection.recordTerminal({ stream: `reconcile:${target}:feature`, watermark: 3, facts: fresh });
  const patterns = detection.selectPatterns({
    repository: target,
    pipeline: 'feature',
    windowMs: 60_000,
    threshold: 2,
    cooldownMs: 0,
  });
  expect(patterns[0]).toMatchObject({
    status: 'eligible',
    sourceRootIds: [first.runId, second.runId].sort(),
  });
  expect(
    detection.selectPatterns({ repository: h.repo, windowMs: 60_000, threshold: 2, cooldownMs: 0 }),
  ).toEqual([]);
});

it('rolls back the ordinary repository_move when improvements storage fails', async () => {
  const h = (current = await harness(undefined, { EXPERIMENTAL_IMPROVEMENTS: '1' }));
  await h.call('repository_add', { path: h.repo });
  const app = h.running.application;
  app.services.improvements.detection.recordTerminal({
    stream: `reconcile:${h.repo}:feature`,
    watermark: 1,
    facts: [],
  });
  app.database.exec(
    "CREATE TRIGGER fail_improvement_move BEFORE UPDATE ON improvement_detection_watermarks BEGIN SELECT RAISE(ABORT, 'injected move failure'); END",
  );
  const target = join(dirname(h.repo), 'moved');
  execFileSync('cp', ['-R', h.repo, target]);
  await expect(h.call('repository_move', { path: h.repo, to: target })).rejects.toThrow(
    'request failed',
  );
  expect(app.services.registry.has(h.repo)).toBe(true);
  expect(app.services.registry.has(target)).toBe(false);
  expect(app.services.improvements.detection.watermark(`reconcile:${h.repo}:feature`)).toBe(1);
});
