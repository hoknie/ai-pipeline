import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  processGroupGone,
  watchDescendants,
  type PsRow,
} from '../../src/platform/process/index.ts';

afterEach(() => vi.restoreAllMocks());

describe('process tree evidence', () => {
  it('keeps a group with living descendants fenced', () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    expect(processGroupGone(1234)).toBe(false);
    expect(processGroupGone(1234, true)).toBe(false);
    expect(kill).toHaveBeenCalledWith(-1234, 0);
  });
  it('does not promote absent original group to proof about escaped descendants', () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('absent'), { code: 'ESRCH' });
    });
    expect(processGroupGone(123)).toBe(false);
    expect(processGroupGone(123, true)).toBe(true);
    expect(processGroupGone(undefined)).toBe(true);
  });

  it.each(['EPERM', 'EIO'])('does not promote %s probes to exit even with containment', (code) => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('denied'), { code });
    });
    expect(processGroupGone(123, true)).toBe(false);
  });

  it('signals current descendants but not ambiguous reparented PIDs or a failed snapshot', async () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const row = (pid: number, ppid: number, pgid: number): PsRow => ({
      pid,
      ppid,
      pgid,
      elapsed: 1,
      cpuSeconds: 0,
      rssKb: 0,
      args: 'fake',
    });
    const snapshot = vi
      .fn()
      .mockResolvedValueOnce([row(200, 100, 200), row(300, 200, 300)])
      .mockResolvedValueOnce([row(200, 1, 200), row(300, 1, 300)])
      .mockRejectedValueOnce(new Error('ps failed'));
    const tree = watchDescendants(100, snapshot);
    await tree.signal('SIGTERM');
    await tree.signal('SIGKILL');
    await tree.signal('SIGKILL');
    expect(kill.mock.calls).toEqual([
      [200, 'SIGTERM'],
      [300, 'SIGTERM'],
    ]);
  });

  it.each([0, 1, 2])(
    'does not escalate a reused PID with a birth estimate only %s seconds apart',
    async (difference) => {
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
      vi.spyOn(Date, 'now').mockReturnValue(100000);
      const row: PsRow = {
        pid: 200,
        ppid: 100,
        pgid: 200,
        elapsed: 10,
        cpuSeconds: 0,
        rssKb: 0,
        args: 'fake',
      };
      const snapshot = vi
        .fn()
        .mockResolvedValueOnce([row])
        .mockResolvedValueOnce([{ ...row, ppid: 1, elapsed: 10 - difference }]);
      const tree = watchDescendants(100, snapshot);
      await tree.signal('SIGTERM');
      await tree.signal('SIGKILL');
      expect(kill.mock.calls).toEqual([[200, 'SIGTERM']]);
    },
  );

  it('does not signal a reused descendant PID even when the next snapshot succeeds', async () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    vi.spyOn(Date, 'now').mockReturnValue(100000);
    const row: PsRow = {
      pid: 200,
      ppid: 100,
      pgid: 200,
      elapsed: 10,
      cpuSeconds: 0,
      rssKb: 0,
      args: 'fake',
    };
    const snapshot = vi
      .fn()
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([{ ...row, ppid: 1, elapsed: 1 }]);
    const tree = watchDescendants(100, snapshot);
    await tree.sample();
    await tree.signal('SIGKILL');
    expect(kill).not.toHaveBeenCalled();
  });
});
