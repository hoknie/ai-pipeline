import {
  reproduction,
  design,
  boundaries,
  finalCheck,
  justification,
} from '../feature/runs/review/audit-fixtures.ts';
import { expect, it } from 'vitest';
import { startRun } from './harness.ts';
import { start } from './queue-harness.ts';
import { CONFIG, finding } from '../feature/runs/review/helpers.ts';

it('preserves exact accepted diff endpoints and case proofs through MCP and a reload', async () => {
  const h = await start(
    CONFIG.replace('stagnant_rounds: 2', 'protocol: cases, stagnant_rounds: 2'),
  );
  const risks = [
    { id: 'null', scenario: 'rename null', expected: 'null survives', evidence: 'payload' },
  ];
  const coverage = [{ id: 'null', evidence: 'read payload' }];
  const check = { command: 'npm run check', result: 'passed', evidence: 'matrix' };
  const proof = {
    matrix: reproduction,
    before: 'null lost',
    neighbor: 'explicit delete works',
    check: check.command,
  };
  h.script({
    code: [0, 1].map((i) => ({
      realWorker: true,
      write: { 'form.ts': 'export const version = ' + i + ';\n' },
      implementation: {
        risks: i ? [{ id: 'null', evidence: 'checked final payload' }] : risks,
        files: ['form.ts'],
        checks: [check],
        resolutions: i ? [{ id: 'R1', change: 'keep raw', tests: 'rename null', proof }] : [],
      },
    })),
    review: [
      { realWorker: true, review: design },
      {
        realWorker: true,
        verdict: 'rejected',
        review: {
          findings: [{ ...finding(), cause: 'rename', justification }],
          resolved: [],
          coverage,
          boundaries,
        },
      },
      {
        realWorker: true,
        review: {
          findings: [],
          familyChecks: [{ id: 'R1', evidence: 'checked all five tests' }],
          resolved: [{ id: 'R1', evidence: 'null preserved' }],
          coverage,
          boundaries,
          finalCheck,
        },
      },
    ],
  });
  const { runId } = await startRun(h, {
    repository: h.repo,
    pipeline: 'feature',
    task: 'preserve null',
  });
  const result = await h.waitFor(
    runId,
    (view) => view.finished || ['failed', 'needs_human'].includes(view.groups[0]!.status),
    30000,
  );
  expect(result.state).toBe('finished');
  await h.restart();
  const attempts = h.running.application.services.runs.states.get(runId).groups[0]!.attempts;
  const commits = attempts.filter((a) => a.stepId === 'code').map((a) => a.report?.reviewHead);
  expect(commits).toEqual([
    expect.stringMatching(/^[a-f0-9]{40,64}$/),
    expect.stringMatching(/^[a-f0-9]{40,64}$/),
  ]);
  expect(commits[0]).not.toBe(commits[1]);
  const repair = attempts.findLast((a) => a.stepId === 'code')!;
  expect(repair.resumeSession).toBeNull();
  expect(repair.input.review?.findings.map((f) => f.id)).toEqual(['R1']);
  expect(repair.report?.implementation?.risks).toEqual([
    { ...risks[0], evidence: 'checked final payload' },
  ]);
  const last = attempts.findLast((a) => a.stepId === 'review')!;
  expect(last.input.review?.diff).toEqual({ base: commits[0], head: commits[1] });
  expect(last.input.review?.implementation?.resolutions[0]?.proof).toEqual(proof);
  expect(last.input.review?.audit).toMatchObject({
    stage: 'delta',
    matrix: design.matrix,
    causes: [{ cause: 'rename', ids: ['R1'], rounds: 1 }],
  });
  expect(last.report?.review?.coverage).toEqual(coverage);
}, 40000);
