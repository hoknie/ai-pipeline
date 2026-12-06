// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from './render.tsx';
import { ResearchResources } from '../src/features/improvements/research/ResearchResources.tsx';
import { useResearchRead } from '../src/features/improvements/research/useResearchRead.ts';
import { improvementUpdates } from '../src/shared/api/live/improvements.ts';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('confirmed improvement reads', () => {
  it('awaits a post-command read rather than an already running snapshot', async () => {
    const responses: Array<(value: string) => void> = [];
    const load = vi.fn(() => new Promise<string>((resolve) => responses.push(resolve)));
    let refresh!: () => Promise<boolean>;
    function Read() {
      const read = useResearchRead('command', load);
      refresh = read.refresh;
      return <p>{read.data}</p>;
    }
    render(<Read />);
    let confirmed = false;
    let result!: Promise<boolean>;
    await act(async () => {
      result = refresh().then((value) => {
        confirmed = true;
        return value;
      });
    });
    await act(async () => responses[0]!('old revision'));
    expect(load).toHaveBeenCalledTimes(2);
    expect(confirmed).toBe(false);
    await act(async () => responses[1]!('post-command revision'));
    expect(await result).toBe(true);
    expect(screen.getByText('post-command revision')).toBeDefined();
  });
  it('applies slow reads despite polling and queues just one following refresh', async () => {
    vi.useFakeTimers();
    let finish!: (value: string) => void;
    const load = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    function Read() {
      const read = useResearchRead('slow', load);
      return <p>{read.data ?? 'loading'}</p>;
    }
    render(<Read />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
      improvementUpdates.invalidate();
    });
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish('confirmed first');
    });
    expect(screen.getByText('confirmed first')).toBeDefined();
    expect(load).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    await act(async () => {
      finish('confirmed second');
    });
    expect(screen.getByText('confirmed second')).toBeDefined();
    expect(load).toHaveBeenCalledTimes(3);
  });
  it('removes protected data when a subsequent authorized read fails', async () => {
    const load = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce('private diff')
      .mockRejectedValueOnce(new Error('not found'));
    function Read() {
      const read = useResearchRead('private', load);
      return (
        <>
          <p>{read.data}</p>
          <p>{read.error}</p>
        </>
      );
    }
    render(<Read />);
    await screen.findByText('private diff');
    await act(async () => improvementUpdates.invalidate());
    await screen.findByText('not found');
    expect(screen.queryByText('private diff')).toBeNull();
  });
  it('retains the last read error while retrying, clearing it only after a confirmed response', async () => {
    let resolve!: (value: string) => void;
    const load = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('Permission changed'))
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      );
    function Read() {
      const read = useResearchRead('same', load);
      return <p>{read.error ?? read.data}</p>;
    }
    render(<Read />);
    await screen.findByText('Permission changed');
    await act(async () => improvementUpdates.invalidate());
    expect(screen.getByText('Permission changed')).toBeDefined();
    await act(async () => resolve('confirmed'));
    await screen.findByText('confirmed');
    expect(screen.queryByText('Permission changed')).toBeNull();
  });
  it('distinguishes a zero reserve from unknown measured money without pricing tokens', () => {
    const usage = {
      reserved: 0,
      reservedTokens: 100,
      measured: null,
      measuredTokens: 42,
      unknown: 1,
      unknownTokens: 0,
    };
    render(
      <ResearchResources
        resources={{ reservations: [], usage: { analysis: usage, generation: usage } }}
      />,
    );
    expect(screen.getAllByText('unknown')).toHaveLength(2);
    expect(screen.getAllByText('42')).toHaveLength(2);
    expect(screen.getAllByText('0')).toHaveLength(2);
    expect(screen.queryByText(/\$/)).toBeNull();
  });
  it('refreshes after live invalidation and discards a late response of the previous scope', async () => {
    let finish!: (value: string) => void;
    const loadA = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const loadB = vi.fn(async () => 'confirmed B');
    function Read({ scope, load }: { scope: string; load: () => Promise<string> }) {
      const read = useResearchRead(scope, load);
      return <p>{read.data}</p>;
    }
    const view = render(<Read scope="A" load={loadA} />);
    view.rerender(<Read scope="B" load={loadB} />);
    await screen.findByText('confirmed B');
    await act(async () => finish('late A'));
    expect(screen.queryByText('late A')).toBeNull();
    await act(async () => {
      improvementUpdates.invalidate();
      improvementUpdates.invalidate();
    });
    await waitFor(() => expect(loadB).toHaveBeenCalledTimes(2));
  });
});
