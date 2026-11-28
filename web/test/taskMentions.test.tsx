import { afterEach, describe, expect, it, vi } from 'vitest';
import { scanTaskMentions } from '../src/shared/lib/markdown/mentions/scanner.ts';
import { markdownMentionKeys } from '../src/shared/lib/markdown/mentions/markdownMentions.ts';
import { taskRefs } from '../src/shared/api/catalog/taskRefsApi.ts';
import { taskReferenceHref } from '../src/shared/lib/markdown/mentions/types.ts';
import { parseRoute, formatRoute } from '../src/shared/lib/nav/route.ts';

afterEach(() => vi.unstubAllGlobals());

describe('task mention keys', () => {
  it('retains word and URL boundaries across adjacent Markdown formatting', () => {
    expect(markdownMentionKeys('word**AIP-477** https://example/**AIP-477**')).toEqual([]);
  });
  it('recognizes keys split across formatting but never across code or explicit links', () => {
    expect(markdownMentionKeys('AIP-**477** **MY**-PROJECT-*8*')).toEqual([
      'AIP-477',
      'MY-PROJECT-8',
    ]);
    expect(markdownMentionKeys('AIP-`477` AIP-[477](#x) `AIP-`477')).toEqual([]);
  });
  it('treats inline atom placeholders and Markdown hard breaks as independent boundaries', () => {
    expect(scanTaskMentions('https://example.test/path\0AIP-477').map(({ key }) => key)).toEqual([
      'AIP-477',
    ]);
    expect(markdownMentionKeys('https://example.test/path  \nAIP-**477**')).toEqual(['AIP-477']);
  });
  it('bounds slug scanning for long uppercase words and retains the maximum valid slug', () => {
    const longest = `${'A'.repeat(40)}-1`;
    const text = `${'A'.repeat(100_000)} ${longest} AIP-477`;
    const start = performance.now();
    expect(scanTaskMentions(text).map(({ key }) => key)).toEqual([longest, 'AIP-477']);
    expect(performance.now() - start).toBeLessThan(1000);
  });
  it('scans URL context once for many punctuation-separated keys in one token', () => {
    const text = 'AIP-1,'.repeat(10_000);
    const start = performance.now();
    const found = scanTaskMentions(text);
    expect(found).toHaveLength(10_000);
    expect(found[0]).toEqual({ key: 'AIP-1', from: 0, to: 5 });
    expect(found.at(-1)).toEqual({ key: 'AIP-1', from: 59_994, to: 59_999 });
    expect(performance.now() - start).toBeLessThan(1000);
  });
  it.each(['/', ':', '?', '#', '=', '&', '%'])(
    'retains URL context after %s until whitespace or NUL',
    (separator) => {
      expect(
        scanTaskMentions(`AIP-1,${separator}AIP-2,AIP-3\0AIP-4 AIP-5`).map(({ key }) => key),
      ).toEqual(['AIP-1', 'AIP-4', 'AIP-5']);
    },
  );
  it('recognizes whole uppercase project slugs, last-dash numbers and punctuation', () => {
    const text = '(AIP-477), **MY-PROJECT-8**. AIP-477! 123-4';
    const found = scanTaskMentions(text);
    expect(found.map((ref) => ref.key)).toEqual(['AIP-477', 'MY-PROJECT-8', 'AIP-477', '123-4']);
    expect(found.every((ref) => text.slice(ref.from, ref.to) === ref.key)).toBe(true);
  });
  it.each([
    'aip-477',
    'xAIP-477',
    'словоAIP-477',
    'AIP-477abc',
    '_AIP-477',
    '/AIP-477',
    'src/AIP-477/file',
    'https://example.test/AIP-477',
    'https://example.test?q=AIP-477',
    'https://example.test#AIP-477',
    'AIP-477.example',
    'mail@AIP-477',
    'AIP-0',
    'AIP-01',
    'AIP-9007199254740992',
    `${'A'.repeat(41)}-1`,
  ])('rejects word/path/URL/invalid token %s', (text) =>
    expect(scanTaskMentions(text)).toEqual([]),
  );
  it('deduplicates Markdown text and excludes code, URLs and explicit link labels', () => {
    expect(
      markdownMentionKeys(
        'AIP-477 **AIP-477** `CODE-1` [LINK-2](#x)\n\n```\nBLOCK-3\n```\nhttps://example.test/URL-4',
      ),
    ).toEqual(['AIP-477']);
  });
});

describe('task reference client', () => {
  it('batches at most 100 unique keys and retains partial successes', async () => {
    const fetch = vi.fn().mockImplementation(async (_url, init) => {
      const keys = JSON.parse(init.body).keys as string[];
      return {
        ok: true,
        json: async () => ({
          refs: [{ key: keys[0], repository: '/repo', id: 'one', ref: 'item', title: 'Title' }],
        }),
      };
    });
    vi.stubGlobal('fetch', fetch);
    const keys = Array.from({ length: 201 }, (_, index) => `AIP-${index + 1}`);
    const refs = await taskRefs([...keys, ...keys]);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls.map((call) => JSON.parse(call[1].body).keys.length)).toEqual([
      100, 100, 1,
    ]);
    expect(refs).toHaveLength(3);
    expect(fetch.mock.calls.every((call) => call[0] === '/api/tasks/refs')).toBe(true);
  });
  it('leaves text alone with an old/unavailable server and skips empty batches', async () => {
    const fetch = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetch);
    expect(await taskRefs([])).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    expect(await taskRefs(['AIP-477', 'AIP-477'])).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('addressed task routes', () => {
  it('round-trips a waiting target across repositories without changing the existing queue routes', () => {
    const ref = {
      key: 'MY-PROJECT-8',
      id: 'item 8',
      repository: '/other project',
      ref: 'item' as const,
      title: 'Title',
    };
    const hash = taskReferenceHref(ref);
    const route = parseRoute(hash);
    expect(route).toMatchObject({
      view: 'queue',
      run: 'item 8',
      repository: '/other project',
      mention: 'MY-PROJECT-8',
    });
    expect(formatRoute(route)).toBe(hash);
    expect(formatRoute(parseRoute('#queue'))).toBe('#queue');
    expect(formatRoute(parseRoute('#queue/new'))).toBe('#queue/new');
    expect(taskReferenceHref({ ...ref, ref: 'run', id: 'run8' })).toBe('#runs/run8');
  });
});
