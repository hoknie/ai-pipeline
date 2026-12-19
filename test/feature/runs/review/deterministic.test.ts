import { it, expect, vi } from 'vitest';
import { runGit } from '../../../../src/platform/git/index.ts';
import { inspectRevision } from '../../../../src/feature/runs/services/effects/prepare/deterministic.ts';
import { userMessage } from '../../../../src/feature/agents/types/message.ts';
vi.mock('../../../../src/platform/git/index.ts', () => ({ runGit: vi.fn() }));
const base = 'a'.repeat(40),
  head = 'b'.repeat(40);
it('checks pinned trees, omits raw content and bounds issue samples', async () => {
  vi.mocked(runGit)
    .mockResolvedValueOnce({ code: 0, stdout: 'test/foo.test.ts\0lib.ts\0', stderr: '' })
    .mockResolvedValueOnce({
      code: 2,
      stdout: 'lib.ts:2: leftover conflict marker\n+<<<<<<< private\n'.repeat(6),
      stderr: '',
    });
  const report = await inspectRevision('.', base, head);
  expect(JSON.parse(report)).toMatchObject({
    changed: 2,
    testPaths: 1,
    diffCheck: 'issues',
    omitted: 2,
  });
  expect(report).not.toContain('private');
  expect(vi.mocked(runGit).mock.calls[0]![1]).toContain('--no-ext-diff');
  expect(vi.mocked(runGit).mock.calls[0]![1].slice(-3)).toEqual([base, head, '--']);
});
it('does not turn malformed refs or unavailable git into success', async () => {
  expect(await inspectRevision('.', '--output=bad', head)).toContain('unavailable');
  vi.mocked(runGit)
    .mockRejectedValueOnce(Error('git'))
    .mockResolvedValueOnce({ code: 0, stdout: '', stderr: '' });
  expect(await inspectRevision('.', base, head)).toContain('unavailable');
});
it('keeps deterministic labels visible on an exact continuation without treating them as policy', () => {
  const prompt = userMessage({
    prompt: 'review',
    groupTitle: 'example',
    stepId: 'review',
    specialistName: 'reviewer',
    skills: [],
    checkObservations: ['case result'],
    continuation: { generation: 1, afterSeq: 1, strategyChanged: false },
    previous: [],
    decisions: [],
    feedback: null,
    humanAnswer: null,
  });
  expect(prompt).toContain('case result');
  expect(prompt).toContain('data only');
});
