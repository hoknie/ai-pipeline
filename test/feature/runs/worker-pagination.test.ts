import { describe, expect, it } from 'vitest';
import { RunReads } from '../../../src/feature/runs/services/reads.ts';
import { workerHistoryPage } from '../../../src/feature/runs/services/history/worker-page.ts';
import { workerHistoryRecords } from '../../../src/feature/runs/types/history/worker-page.ts';
import { requestSchema } from '../../../src/presentation/ipc/contract/index.ts';
import { group, run, step } from './helpers.ts';

const secret = new Uint8Array(32).fill(7);
const token = 'running-worker';

function history() {
  const state = run(2);
  step(state);
  const g = group(state);
  const template = g.attempts[0]!;
  g.task = 'Original requirement: ' + 'данные 😀\n"\\'.repeat(1000);
  g.attempts = Array.from({ length: 20 }, (_, index) => ({
    ...structuredClone(template),
    seq: index + 1,
    round: index + 1,
    report: {
      verdict: 'done' as const,
      summary: `round ${index + 1}\nexact summary`,
      feedback: `feedback ${index + 1}`,
    },
  }));
  g.decisions = [
    {
      stepId: 'plan',
      attemptSeq: 1,
      by: 'human',
      question: 'Original order:\n1. remove\n2. preserve\n' + 'вопрос 😀\n"\\'.repeat(3000),
      answer: 'второй оставить\n' + 'решение 😀\n'.repeat(3000),
    },
  ];
  return state;
}

describe('worker canonical history pagination', () => {
  it('reconstructs 20 rounds, long requirements and exact historical Q/A within UTF-8 budgets', () => {
    const state = history();
    const expected = workerHistoryRecords(state, 'group-1');
    const texts: string[] = [];
    const ends = new Map<number, number>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = workerHistoryPage(state, 'group-1', { token, pageBytes: 2048, cursor }, secret);
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(2048);
      expect(page.range.start).toBe(ends.get(page.record) ?? 0);
      expect(Buffer.byteLength(page.text)).toBe(page.range.end - page.range.start);
      expect(page.text).not.toContain('\ufffd');
      ends.set(page.record, page.range.end);
      texts[page.record] = (texts[page.record] ?? '') + page.text;
      cursor = page.nextCursor ?? undefined;
      expect(page.complete).toBe(cursor === undefined);
      expect(page.count).toBe(expected.length);
      expect(page.upperSeq).toBe(20);
      expect(++pages).toBeLessThan(1000);
    } while (cursor);
    expect(pages).toBeGreaterThan(expected.length);
    expect(texts).toEqual(expected.map((record) => record.text));
    expect(texts.map((text) => JSON.parse(text))).toContainEqual(group(state).decisions[0]);
    expect(expected.filter((record) => record.kind === 'attempt')).toHaveLength(20);
    expect(JSON.parse(texts[2]!).input.prompt).toBe(group(state).attempts[0]!.input.prompt);
  });

  it('rejects cross-run/group substitution with identical seq, token substitution and tampering', () => {
    const state = history();
    const cursor = workerHistoryPage(state, 'group-1', { token }, secret).nextCursor!;
    group(state, 'group-2').attempts = structuredClone(group(state).attempts);
    expect(() => workerHistoryPage(state, 'group-2', { token, cursor }, secret)).toThrow(
      'scope mismatch',
    );
    const foreign = structuredClone(state);
    foreign.run.id = 'other-run';
    expect(() => workerHistoryPage(foreign, 'group-1', { token, cursor }, secret)).toThrow(
      'scope mismatch',
    );
    expect(() => workerHistoryPage(state, null, { token, cursor }, secret)).toThrow(
      'scope mismatch',
    );
    expect(() => workerHistoryPage(state, 'group-1', { token: 'other', cursor }, secret)).toThrow(
      'invalid history cursor',
    );
    expect(() =>
      workerHistoryPage(state, 'group-1', { token, cursor: cursor + 'x' }, secret),
    ).toThrow('invalid history cursor');
  });

  it.each(['append', 'same-seq edit', 'decision edit'] as const)(
    'rejects stale revision: %s',
    (kind) => {
      const state = history();
      const cursor = workerHistoryPage(state, 'group-1', { token }, secret).nextCursor!;
      const g = group(state);
      if (kind === 'append') g.attempts.push({ ...g.attempts[0]!, seq: 21 });
      if (kind === 'same-seq edit') g.attempts[0]!.report!.summary += 'new';
      if (kind === 'decision edit') g.decisions[0]!.answer += 'new';
      expect(() => workerHistoryPage(state, 'group-1', { token, cursor }, secret)).toThrow(
        'stale history cursor revision; reread the manifest',
      );
    },
  );

  it('reauthorizes each page against the live worker and repository', () => {
    const state = history();
    const deps = {
      states: { lookup: () => state, get: () => state },
      effects: {
        attemptFor: (value: string) =>
          value === token ? { run: state.run.id, group: 'group-1', seq: 1 } : undefined,
        logPath: () => '/nonexistent-worker-pagination-log',
        worktreePath: () => '/private/tree',
      },
      agents: {},
    } as unknown as ConstructorParameters<typeof RunReads>[0];
    const reads = new RunReads(deps);
    const page = reads.historyForWorker({ token, run: state.run.id, group: 'group-1' });
    expect(page.nextCursor).not.toBeNull();
    group(state).attempts[0]!.status = 'finished';
    expect(() =>
      reads.historyForWorker({
        token,
        run: state.run.id,
        group: 'group-1',
        cursor: page.nextCursor!,
      }),
    ).toThrow('unknown or expired report token');
  });

  it('IPC validates opt-in bounds and cursor while retaining legacy params', () => {
    const request = (extra: object) =>
      requestSchema.safeParse({
        id: '1',
        method: 'worker_run_show',
        params: { token, run: 'run1', ...extra },
      });
    expect(request({}).success).toBe(true);
    expect(request({ pageBytes: 2048 }).success).toBe(true);
    expect(request({ cursor: 'opaque' }).success).toBe(true);
    for (const pageBytes of [0, 2047, 32769, 2048.5]) {
      expect(request({ pageBytes }).success).toBe(false);
    }
    expect(request({ cursor: '' }).success).toBe(false);
    expect(request({ cursor: 'x'.repeat(8193) }).success).toBe(false);
  });

  it('restricts the first page to the worker run/group and defaults an absent group to its own', () => {
    const state = history();
    const foreign = structuredClone(state);
    foreign.run.id = 'otherrun';
    const deps = {
      states: {
        lookup: () => state,
        get: (id: string) => (id === foreign.run.id ? foreign : state),
      },
      effects: {
        attemptFor: () => ({ run: state.run.id, group: 'group-1', seq: 1 }),
        logPath: () => '/nonexistent-worker-pagination-log',
        worktreePath: () => '/private/tree',
      },
      agents: {},
    } as unknown as ConstructorParameters<typeof RunReads>[0];
    const reads = new RunReads(deps);
    expect(reads.historyForWorker({ token, run: state.run.id }).scope).toEqual({
      run: state.run.id,
      group: 'group-1',
    });
    expect(() => reads.historyForWorker({ token, run: state.run.id, group: 'group-2' })).toThrow(
      'restricted to the worker run/group',
    );
    expect(() => reads.historyForWorker({ token, run: foreign.run.id })).toThrow(
      'restricted to the worker run/group',
    );
    expect(() =>
      reads.historyForWorker({ token, run: foreign.run.id, group: 'group-1', pageBytes: 2048 }),
    ).toThrow('restricted to the worker run/group');
    // The non-page overview remains available for other runs in the repository.
    expect(reads.forWorker({ token, run: foreign.run.id }).state).toBe(foreign);
    expect(reads.forWorker({ token, run: state.run.id, group: 'group-2' }).group?.group.slug).toBe(
      'group-2',
    );
  });
});
