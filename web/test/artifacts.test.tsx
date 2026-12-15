// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ArtifactsTab } from '../src/features/runs/files/ArtifactsTab.tsx';
import type { ArtifactView } from '../src/shared/api/types.ts';

import { fakeApi } from './fixtures.ts';
import { setWindowWidth } from './media.ts';
import { cleanup, fireEvent, render, screen, within } from './render.tsx';

afterEach(() => cleanup());

const artifact = (over: Partial<ArtifactView> = {}): ArtifactView => ({
  id: 'a1',
  step: 'review',
  stepName: 'Inspector',
  seq: 2,
  specialist: 'reviewer',
  title: 'Review summary',
  fileName: 'report.md',
  size: 1536,
  createdAt: new Date(2026, 0, 10, 14, 32).getTime(),
  preview: 'markdown',
  ...over,
});

function mount(list: ArtifactView[], text = '# Heading\n\nbody') {
  const api = fakeApi({
    groupArtifacts: vi.fn(async () => list),
    artifactText: vi.fn(async () => text),
  });
  const onError = vi.fn();
  render(
    <ArtifactsTab
      api={api}
      runId="run1"
      group="login"
      count={list.length}
      revision={0}
      onError={onError}
    />,
  );
  return { api, onError };
}

describe('artifacts tab', () => {
  it('shows the step, title, file, date and size of an artifact', async () => {
    mount([artifact()]);
    const row = (await screen.findByText('Review summary')).closest('tr')!;
    const cells = within(row).getAllByRole('cell');
    expect(cells[0]!.textContent).toBe('Inspector · #2');
    expect(cells[0]!.getAttribute('title')).toBe('review · reviewer');
    expect(cells[2]!.querySelector('code')?.textContent).toBe('report.md');
    const time = cells[3]!.querySelector('time')!;
    expect(time.getAttribute('datetime')).toBe(new Date(2026, 0, 10, 14, 32).toISOString());
    expect(time.getAttribute('title')).toBeTruthy();
    expect(cells[4]!.textContent).toBe('1.5 KB');
  });

  it('offers a download for every file and an open button only for a preview', async () => {
    mount([artifact(), artifact({ id: 'a2', fileName: 'data.zip', preview: null, size: 12 })]);
    await screen.findByText('report.md');
    expect(screen.getByRole('button', { name: 'Open report.md' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open data.zip' })).toBeNull();
    const link = screen.getByRole('link', { name: 'Download data.zip' });
    expect(link.getAttribute('href')).toBe('/api/runs/run1/groups/login/artifacts/a2');
    expect(link.hasAttribute('download')).toBe(true);
    expect(screen.getByText('12 B')).toBeTruthy();
  });

  it('renders a markdown artifact as markdown', async () => {
    const restore = setWindowWidth(1600);
    const { api } = mount([artifact()]);
    fireEvent.click(await screen.findByRole('button', { name: 'Open report.md' }));
    const heading = await screen.findByRole('heading', { name: 'Heading' });
    expect(heading).toBeTruthy();
    expect(api.artifactText).toHaveBeenCalledWith('run1', 'login', 'a1');
    restore();
  });

  it('shows a log as it is', async () => {
    const restore = setWindowWidth(1600);
    mount([artifact({ fileName: 'build.log', preview: 'log' })], '# not a heading\n  x');
    fireEvent.click(await screen.findByRole('button', { name: 'Open build.log' }));
    const pre = await screen.findByText(/# not a heading/);
    expect(pre.tagName).toBe('PRE');
    expect(screen.queryByRole('heading', { name: 'not a heading' })).toBeNull();
    restore();
  });

  it('shows title, file name, download and close in the preview', async () => {
    const restore = setWindowWidth(1600);
    mount([artifact()]);
    fireEvent.click(await screen.findByRole('button', { name: 'Open report.md' }));
    const pane = await screen.findByRole('dialog', { name: 'Review summary' });
    expect(within(pane).getByText('Review summary')).toBeTruthy();
    expect(within(pane).getByText('report.md')).toBeTruthy();
    expect(within(pane).getByRole('link', { name: 'Download report.md' })).toBeTruthy();
    fireEvent.click(within(pane).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    restore();
  });

  it('does not request a file bigger than the preview limit', async () => {
    const restore = setWindowWidth(1600);
    const { api } = mount([artifact({ size: 2 * 1024 * 1024 })]);
    expect(await screen.findByText('2 MB')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Open report.md' }));
    expect(await screen.findByText(/larger than 1 MB/)).toBeTruthy();
    const previewPane = screen.getByRole('dialog');
    const links = within(previewPane).getAllByRole('link', { name: 'Download report.md' });
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/api/runs/run1/groups/login/artifacts/a1',
      '/api/runs/run1/groups/login/artifacts/a1',
    ]);
    expect(api.artifactText).not.toHaveBeenCalled();
    restore();
  });

  it('shows a failure to load as text', async () => {
    const restore = setWindowWidth(1600);
    const api = fakeApi({
      groupArtifacts: vi.fn(async () => [artifact()]),
      artifactText: vi.fn(async () => {
        throw new Error('gone');
      }),
    });
    render(
      <ArtifactsTab
        api={api}
        runId="run1"
        group="login"
        count={1}
        revision={0}
        onError={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Open report.md' }));
    expect((await screen.findByRole('alert')).textContent).toContain('gone');
    restore();
  });

  it('opens the preview in a dialog on a narrow screen', async () => {
    const restore = setWindowWidth(400);
    mount([artifact()]);
    fireEvent.click(await screen.findByRole('button', { name: 'Open report.md' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('heading', { name: 'Heading' })).toBeTruthy();
    restore();
  });

  it.each([400, 1600])(
    'opens images in a modal at %s px, without requesting text',
    async (width) => {
      const restore = setWindowWidth(width);
      const { api } = mount([artifact({ fileName: 'screen.png', preview: 'image' })]);
      const open = await screen.findByRole('button', { name: 'Open screen.png' });
      open.focus();
      fireEvent.click(open);
      const dialog = await screen.findByRole('dialog', { name: 'Review summary' });
      const image = within(dialog).getByRole('img', { name: 'Review summary' });
      expect(image.getAttribute('src')).toBe('/api/runs/run1/groups/login/artifacts/a1?inline=1');
      expect(within(dialog).getByRole('status')).toBeTruthy();
      fireEvent.load(image);
      expect(within(dialog).queryByRole('status')).toBeNull();
      expect(api.artifactText).not.toHaveBeenCalled();
      fireEvent.keyDown(dialog, { key: 'Escape' });
      await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await vi.waitFor(() => expect(document.activeElement).toBe(open));
      restore();
    },
  );

  it('shows image errors with a download and retries when reopened', async () => {
    mount([artifact({ fileName: 'screen.webp', preview: 'image' })]);
    fireEvent.click(await screen.findByRole('button', { name: 'Open screen.webp' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.error(within(dialog).getByRole('img'));
    expect(within(dialog).getByRole('alert').textContent).toContain('Cannot display the image');
    expect(within(dialog).getByRole('link', { name: 'Download screen.webp' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open screen.webp' }));
    expect(within(screen.getByRole('dialog')).getByRole('img')).toBeTruthy();
  });

  it('does not load oversized images', async () => {
    const { api } = mount([
      artifact({ fileName: 'large.png', preview: 'image', size: 2 * 1024 * 1024 }),
    ]);
    fireEvent.click(await screen.findByRole('button', { name: 'Open large.png' }));
    expect(await screen.findByText(/larger than 1 MB/)).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    expect(api.artifactText).not.toHaveBeenCalled();
  });

  it('reports a failed list', async () => {
    const api = fakeApi({
      groupArtifacts: vi.fn(async () => {
        throw new Error('no list');
      }),
    });
    const onError = vi.fn();
    render(
      <ArtifactsTab
        api={api}
        runId="run1"
        group="login"
        count={1}
        revision={0}
        onError={onError}
      />,
    );
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('no list'));
  });
});
