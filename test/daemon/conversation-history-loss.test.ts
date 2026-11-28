import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CODE_ONLY_CONFIG } from './harness.ts';
import { run, start } from './control-harness.ts';

describe.each(['codex', 'kilo', 'cline', 'copilot'])('%s exact history loss', (runtime) => {
  it('keeps legacy failure instead of automatically starting a fresh full conversation', async () => {
    const h = await start(
      CODE_ONLY_CONFIG.replace(
        'coder: { name: Coder }',
        `coder: { name: Coder, runtime: ${runtime} }`,
      ),
    );
    h.script({ code: [{ verdict: 'needs_human', feedback: 'Continue?' }, {}] });
    const id = await run(h);
    await h.waitFor(id, (view) => view.groups[0]?.status === 'needs_human');
    const calls = () =>
      readFileSync(join(h.fakeState, 'calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    const first = calls()[0]!;
    rmSync(first.historyFile);
    expect(existsSync(first.home)).toBe(true);
    await h.restart();
    await h.call('answer', { runId: id, group: 'g1', answer: 'Keep the original contract' });
    await h.waitFor(id, (view) => view.finished);
    expect((await h.status(id)).groups[0]?.status).toBe('failed');
    expect(calls()).toHaveLength(1);
    const attempts = (await h.group(id, 'g1')).attempts;
    expect(attempts).toHaveLength(2);
    expect(attempts[1]?.status).toBe('failed');
  });
});

it('replays cleanup for a finished manual-delivery run without changing attempt history', async () => {
  const h = await start(
    CODE_ONLY_CONFIG.replace('coder: { name: Coder }', 'coder: { name: Coder, runtime: codex }'),
  );
  h.script({ code: [{}] });
  const id = await run(h);
  await h.waitFor(id, (view) => view.finished);
  const call = JSON.parse(readFileSync(join(h.fakeState, 'calls.jsonl'), 'utf8').trim());
  const before = (await h.group(id, 'g1')).attempts;
  mkdirSync(call.home, { recursive: true });
  writeFileSync(join(call.home, 'crash-leftover'), 'private history');
  const neighbor = join(call.home, '..', '..', 'neighbor');
  mkdirSync(neighbor, { recursive: true });
  writeFileSync(join(neighbor, 'keep'), 'unrelated');
  await h.restart();
  expect(existsSync(call.home)).toBe(false);
  expect(existsSync(join(neighbor, 'keep'))).toBe(true);
  expect((await h.group(id, 'g1')).attempts).toEqual(before);
});
