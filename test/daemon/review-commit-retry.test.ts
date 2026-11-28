import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { git } from '../../src/platform/git/index.ts';
import { groupRef, runRef } from '../../src/feature/runs/types/index.ts';
import { run, start, until } from './control-harness.ts';

const CONFIG = `swarm:
  specialists:
    coder: { name: Coder, runtime: codex }
    reviewer: { name: Reviewer, runtime: codex, permissions: read }
  pipelines:
    feature:
      steps:
        - { id: code, specialist: coder }
        - id: review
          specialist: reviewer
          on_reject: { goto: code, max_rounds: 3, review: {} }
`;

it('delivers a detached implementation after update-ref failure and a retry without new edits', async () => {
  const h = await start(CONFIG);
  const implementation = { files: ['fixed.ts'], resolutions: [], checks: [] };
  h.script({
    code: [
      {
        realWorker: true,
        implementation,
        write: { 'fixed.ts': 'export const preserved = true;\n' },
        exitWaitFor: h.gate('commit'),
      },
      { implementation },
    ],
    review: [{ review: { findings: [], resolved: [] } }],
  });
  const id = await run(h);
  const state = () => h.running.application.services.runs.states.get(id);
  await until('done report before exit', () => Boolean(state().groups[0]?.attempts[0]?.report));
  const first = JSON.parse(
    readFileSync(join(h.fakeState, 'calls.jsonl'), 'utf8').trim().split('\n')[0]!,
  ) as { cwd: string };
  const ref = groupRef(state().run, 'g1');
  const base = await git(first.cwd, 'rev-parse', ref);
  const lock = resolve(first.cwd, await git(first.cwd, 'rev-parse', '--git-path', `${ref}.lock`));
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, '');
  try {
    h.open('commit');
    await h.waitFor(id, (view) => view.groups[0]?.status === 'failed');
    expect(await git(first.cwd, 'rev-parse', ref)).toBe(base);
    expect(await git(first.cwd, 'rev-parse', 'HEAD')).not.toBe(base);
    expect(await git(first.cwd, 'status', '--porcelain')).toBe('');
  } finally {
    rmSync(lock, { force: true });
  }
  await h.call('retry', { runId: id, group: 'g1' });
  await h.waitFor(id, (view) => view.finished);
  expect(state().groups[0]?.status).toBe('merged');
  expect(await git(h.repo, 'show', `${ref}:fixed.ts`)).toBe('export const preserved = true;');
  expect(await git(h.repo, 'show', `${runRef(state().run)}:fixed.ts`)).toBe(
    'export const preserved = true;',
  );
  expect(existsSync(lock)).toBe(false);
});
