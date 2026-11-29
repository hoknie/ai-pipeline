// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from './render.tsx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../src/app/App.tsx';
import { ApiError } from '../src/shared/api/api.ts';

import {
  FakeSocket,
  configView,
  fakeApi,
  openFake,
  queueOf,
  repositoryView,
  settingsOf,
  specialistEntry,
  systemView,
  tagFolder,
} from './fixtures.ts';

beforeEach(() => {
  window.location.hash = '#settings/queue';
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function show(queue = queueOf(), overrides = {}, hash = '#settings/queue') {
  window.location.hash = hash;
  const api = fakeApi({ queue: vi.fn(async () => queue), ...overrides });
  render(<App api={api} openStream={openFake} />);
  return api;
}

function stream(): FakeSocket {
  const source = FakeSocket.last;
  if (!source) throw new Error('no event source');
  return source;
}

describe('queue settings block', () => {
  const settingsBlock = async () =>
    within(await screen.findByRole('region', { name: 'queue settings' }));

  it('shows the three switches with hints, the repository and no start or pause', async () => {
    show(queueOf());
    const block = await settingsBlock();
    for (const name of [
      'Keep running when empty',
      'Answer questions',
      'Skip failed',
      'Auto delivery by default',
    ]) {
      expect(block.getByRole('switch', { name })).toBeTruthy();
    }
    expect(block.getByText(/does not stop when it becomes empty/)).toBeTruthy();
    expect(block.getByText(/leaves its place/)).toBeTruthy();
    expect(block.getByText(/tasks without their own auto delivery/)).toBeTruthy();
    expect(block.getByText(/the queue of repo/)).toBeTruthy();
    expect(block.getByRole('link', { name: 'Open the queue' }).getAttribute('href')).toBe('#queue');
    expect(block.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(block.queryByLabelText('Parallelism')).toBeNull();
  });

  it('sends only skipFailed when the switch is turned on', async () => {
    const api = show(queueOf({ parallel: 2 }), {
      queueSettings: vi.fn(async () => queueOf({ parallel: 2, skipFailed: true })),
    });
    const block = await settingsBlock();
    const toggle = block.getByRole('switch', { name: 'Skip failed' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    await waitFor(() => expect(api.queueSettings).toHaveBeenCalledWith({ skipFailed: true }));
    await waitFor(() =>
      expect(block.getByRole('switch', { name: 'Skip failed' }).getAttribute('aria-checked')).toBe(
        'true',
      ),
    );
    expect(
      block.getByRole('switch', { name: 'Keep running when empty' }).getAttribute('aria-checked'),
    ).toBe('false');
    expect(api.queueSettings).toHaveBeenCalledTimes(1);
  });

  it('returns the switch and shows the error when the server refuses', async () => {
    show(queueOf(), {
      queueSettings: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    const block = await settingsBlock();
    fireEvent.click(block.getByRole('switch', { name: 'Keep running when empty' }));
    await screen.findAllByText('boom');
    expect(
      block.getByRole('switch', { name: 'Keep running when empty' }).getAttribute('aria-checked'),
    ).toBe('false');
  });

  it('follows the queue event', async () => {
    show(queueOf());
    const block = await settingsBlock();
    act(() => {
      stream().open();
      stream().send({
        event: 'queue',
        seq: 5,
        queue: queueOf({ autopilot: true, skipFailed: true }),
      });
    });
    await waitFor(() =>
      expect(
        block.getByRole('switch', { name: 'Keep running when empty' }).getAttribute('aria-checked'),
      ).toBe('true'),
    );
    expect(block.getByRole('switch', { name: 'Skip failed' }).getAttribute('aria-checked')).toBe(
      'true',
    );
  });

  it('writes delivery.auto to the project settings when auto delivery is turned off', async () => {
    const api = show(queueOf({ autoDeliver: true }));
    const block = await settingsBlock();
    const toggle = await waitFor(() => {
      const found = block.getByRole<HTMLButtonElement>('switch', {
        name: 'Auto delivery by default',
      });
      expect(found.disabled).toBe(false);
      return found;
    });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(api.writeSetting).toHaveBeenCalledWith('delivery.auto', false, null, 'project'),
    );
    act(() => {
      stream().open();
      stream().send({ event: 'queue', seq: 5, queue: queueOf({ autoDeliver: false }) });
    });
    await waitFor(() =>
      expect(
        block
          .getByRole('switch', { name: 'Auto delivery by default' })
          .getAttribute('aria-checked'),
      ).toBe('false'),
    );
  });

  const projectSetting = (path: string, value: boolean | string) =>
    configView({
      settingsFiles: {
        global: { file: '/xdg/aip/settings.yaml', revision: 'g1' },
        project: { file: '/repo/aip/settings.yaml', revision: 'p1' },
      },
      settings: settingsOf({ [path]: { path, value, file: '/repo/aip/settings.yaml' } }),
    });

  it('writes the value set in the project file back to the project file', async () => {
    const api = show(queueOf({ autoDeliver: true }), {
      config: vi.fn(async () => projectSetting('delivery.auto', true)),
    });
    const block = await settingsBlock();
    const toggle = await waitFor(() => {
      const found = block.getByRole<HTMLButtonElement>('switch', {
        name: 'Auto delivery by default',
      });
      expect(found.disabled).toBe(false);
      return found;
    });
    expect(block.getByText('Saved to the project file: /repo/aip/settings.yaml')).toBeTruthy();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(api.writeSetting).toHaveBeenCalledWith('delivery.auto', false, 'p1', 'project'),
    );
  });

  it('says that a value not in the project file comes from the shared one', async () => {
    show(queueOf({ autoDeliver: true }));
    const block = await settingsBlock();
    await waitFor(() =>
      expect(
        block.getAllByText(
          'Taken from the shared file; a change is saved to the project file: /repo/aip/settings.yaml',
        ).length,
      ).toBe(2),
    );
  });

  it('disables auto delivery while the configuration is invalid', async () => {
    show(queueOf({ autoDeliver: null }));
    const block = await settingsBlock();
    expect(
      block.getByRole<HTMLButtonElement>('switch', { name: 'Auto delivery by default' }).disabled,
    ).toBe(true);
    expect(block.getAllByText('The configuration is not valid').length).toBeGreaterThan(0);
  });
});

describe('delivery mode in the queue settings', () => {
  const settingsBlock = async () =>
    within(await screen.findByRole('region', { name: 'queue settings' }));

  it('shows the mode and writes delivery.mode to the project settings', async () => {
    const api = show(queueOf({ deliveryMode: 'worktree' }));
    const block = await settingsBlock();
    const select = await waitFor(() => {
      const found = block.getByRole<HTMLButtonElement>('combobox', { name: 'Delivery mode' });
      expect(found.disabled).toBe(false);
      return found;
    });
    expect(select.textContent).toBe('In the working tree');
    fireEvent.keyDown(select, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('option', { name: 'Commit' }));
    await waitFor(() =>
      expect(api.writeSetting).toHaveBeenCalledWith('delivery.mode', 'commit', null, 'project'),
    );
    act(() => {
      stream().open();
      stream().send({ event: 'queue', seq: 5, queue: queueOf({ deliveryMode: 'commit' }) });
    });
    await waitFor(() =>
      expect(block.getByRole('combobox', { name: 'Delivery mode' }).textContent).toBe('Commit'),
    );
  });

  const settingsFiles = {
    global: { file: '/xdg/aip/settings.yaml', revision: 'g1' },
    project: { file: '/repo/aip/settings.yaml', revision: 'p1' },
  };
  const pick = async (name: string) => {
    const block = await settingsBlock();
    const select = await waitFor(() => {
      const found = block.getByRole<HTMLButtonElement>('combobox', { name: 'Delivery mode' });
      expect(found.disabled).toBe(false);
      return found;
    });
    fireEvent.keyDown(select, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('option', { name }));
  };

  it('writes the mode set in the project file back to the project file', async () => {
    const api = show(queueOf({ deliveryMode: 'worktree' }), {
      config: vi.fn(async () =>
        configView({
          settingsFiles,
          settings: settingsOf({
            'delivery.mode': {
              path: 'delivery.mode',
              value: 'worktree',
              file: '/repo/aip/settings.yaml',
            },
          }),
        }),
      ),
    });
    const block = await settingsBlock();
    await pick('Commit');
    await waitFor(() =>
      expect(api.writeSetting).toHaveBeenCalledWith('delivery.mode', 'commit', 'p1', 'project'),
    );
    expect(block.getByText('Saved to the project file: /repo/aip/settings.yaml')).toBeTruthy();
  });

  it('is unavailable while the configuration is invalid', async () => {
    show(queueOf({ deliveryMode: null }));
    const invalid = await settingsBlock();
    expect(
      invalid.getByRole<HTMLButtonElement>('combobox', { name: 'Delivery mode' }).disabled,
    ).toBe(true);
    expect(invalid.getAllByText('The configuration is not valid').length).toBeGreaterThan(0);
  });

  it('shows an error when the configuration cannot be read', async () => {
    show(queueOf({}), {
      config: vi.fn(async () => {
        throw new Error('config unreadable');
      }),
    });
    const block = await settingsBlock();
    expect((await block.findAllByText('config unreadable')).length).toBeGreaterThan(0);
  });

  it('toggling auto delivery then choosing a mode writes both without conflict', async () => {
    let revision = 'p1';
    const api = show(queueOf({ autoDeliver: true, deliveryMode: 'worktree' }), {
      config: vi.fn(async () =>
        configView({
          settingsFiles: { ...settingsFiles, project: { ...settingsFiles.project, revision } },
        }),
      ),
      writeSetting: vi.fn(async () => {
        revision = 'p2';
        return { ok: true as const, revision: 'p2' };
      }),
    });
    const block = await settingsBlock();
    const toggle = await waitFor(() => {
      const found = block.getByRole<HTMLButtonElement>('switch', {
        name: 'Auto delivery by default',
      });
      expect(found.disabled).toBe(false);
      return found;
    });
    const reads = vi.mocked(api.config).mock.calls.length;
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(api.writeSetting).toHaveBeenCalledWith('delivery.auto', false, 'p1', 'project'),
    );
    await waitFor(() => expect(vi.mocked(api.config).mock.calls.length).toBeGreaterThan(reads));
    await pick('Branch');
    await waitFor(() =>
      expect(api.writeSetting).toHaveBeenCalledWith('delivery.mode', 'branch', 'p2', 'project'),
    );
  });

  it('shows a write conflict and writes the next time with the re-read revision', async () => {
    let revision = 'p1';
    const writeSetting = vi
      .fn()
      .mockImplementationOnce(async () => {
        revision = 'p3';
        return { ok: false as const, reason: 'conflict' as const, message: 'changed' };
      })
      .mockImplementation(async () => ({ ok: true as const, revision: 'p4' }));
    const api = show(queueOf({ deliveryMode: 'worktree' }), {
      config: vi.fn(async () =>
        configView({
          settingsFiles: { ...settingsFiles, project: { ...settingsFiles.project, revision } },
        }),
      ),
      writeSetting,
    });
    const block = await settingsBlock();
    const reads = vi.mocked(api.config).mock.calls.length;
    await pick('Commit');
    await waitFor(() => expect(block.getByText('Not saved: changed')).toBeTruthy());
    await waitFor(() => expect(vi.mocked(api.config).mock.calls.length).toBeGreaterThan(reads));
    await pick('Branch');
    await waitFor(() =>
      expect(writeSetting).toHaveBeenLastCalledWith('delivery.mode', 'branch', 'p3', 'project'),
    );
  });
});

describe('answer of the autopilot in the queue settings', () => {
  const settingsBlock = async () =>
    within(await screen.findByRole('region', { name: 'queue settings' }));

  it('turns answers on with only autoAnswer and returns the switch on an error', async () => {
    const api = show(queueOf(), {
      queueSettings: vi.fn(async () => queueOf({ autoAnswer: true })),
    });
    const block = await settingsBlock();
    fireEvent.click(block.getByRole('switch', { name: 'Answer questions' }));
    await waitFor(() => expect(api.queueSettings).toHaveBeenCalledWith({ autoAnswer: true }));
    await waitFor(() =>
      expect(
        block.getByRole('switch', { name: 'Answer questions' }).getAttribute('aria-checked'),
      ).toBe('true'),
    );
  });

  it('returns the answers switch when the server refuses', async () => {
    show(queueOf(), {
      queueSettings: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    const block = await settingsBlock();
    fireEvent.click(block.getByRole('switch', { name: 'Answer questions' }));
    await screen.findAllByText('boom');
    expect(
      block.getByRole('switch', { name: 'Answer questions' }).getAttribute('aria-checked'),
    ).toBe('false');
  });

  it('notes that the answer has no effect while answers are off, until a queue event', async () => {
    show(queueOf());
    const block = await settingsBlock();
    const note = 'Has no effect while "Answer questions" is off';
    expect(block.getByText(note)).toBeTruthy();
    act(() => {
      stream().open();
      stream().send({ event: 'queue', seq: 5, queue: queueOf({ autoAnswer: true }) });
    });
    await waitFor(() => expect(block.queryByText(note)).toBeNull());
  });

  it('saves the answer text while answers are off', async () => {
    const api = show(queueOf(), {
      queueSettings: vi.fn(async () => queueOf({ autopilotAnswer: 'Pick' })),
    });
    const block = await settingsBlock();
    const field = block.getByRole<HTMLTextAreaElement>('textbox', { name: 'Answer to questions' });
    fireEvent.change(field, { target: { value: 'Pick' } });
    fireEvent.click(block.getByRole('button', { name: 'Save answer' }));
    await waitFor(() =>
      expect(api.queueSettings).toHaveBeenCalledWith({ autopilotAnswer: 'Pick' }),
    );
  });

  it('shows the default text, saves a text and resets it', async () => {
    const api = show(queueOf({ autopilotAnswerDefault: 'Agree with all' }), {
      queueSettings: vi.fn(async () => queueOf({ autopilotAnswer: 'Pick the simplest' })),
    });
    const block = await settingsBlock();
    const field = block.getByRole<HTMLTextAreaElement>('textbox', { name: 'Answer to questions' });
    expect(field.value).toBe('Agree with all');
    const save = block.getByRole<HTMLButtonElement>('button', { name: 'Save answer' });
    const reset = block.getByRole<HTMLButtonElement>('button', { name: 'Default answer' });
    expect(save.disabled).toBe(true);
    expect(reset.disabled).toBe(true);
    fireEvent.change(field, { target: { value: '  Pick the simplest ' } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() =>
      expect(api.queueSettings).toHaveBeenCalledWith({ autopilotAnswer: 'Pick the simplest' }),
    );
    await waitFor(() => expect(field.value).toBe('Pick the simplest'));
    await waitFor(() => expect(reset.disabled).toBe(false));
    fireEvent.click(reset);
    await waitFor(() =>
      expect(api.queueSettings).toHaveBeenLastCalledWith({ autopilotAnswer: null }),
    );
  });

  it('keeps unsaved text over a queue event', async () => {
    show(queueOf({ autopilotAnswerDefault: 'Agree with all' }));
    const block = await settingsBlock();
    const field = block.getByRole<HTMLTextAreaElement>('textbox', { name: 'Answer to questions' });
    fireEvent.change(field, { target: { value: 'My own text' } });
    act(() => {
      stream().open();
      stream().send({
        event: 'queue',
        seq: 5,
        queue: queueOf({
          autopilotAnswer: 'Another answer',
          autopilotAnswerDefault: 'Agree with all',
        }),
      });
    });
    expect(field.value).toBe('My own text');
  });
});

const GLOBAL_FILE = '/xdg/aip/settings.yaml';
const PROJECT_FILE = '/repo/aip/settings.yaml';
const FILES = {
  global: { file: GLOBAL_FILE, revision: 'g1' },
  project: { file: PROJECT_FILE, revision: 'p1' },
};

const GLOBAL_GROUPS = [
  'General',
  'Agents',
  'Delivery',
  'Queue',
  'Runtimes',
  'Swarm',
  'Observers',
  'AIP improvement',
  'Integrations',
  'Projects',
  'System',
];
const PROJECT_GROUPS = [
  'General',
  'Agents',
  'Delivery',
  'Queue',
  'Swarm',
  'AIP improvement',
  'Tags',
];

const groupNav = () => screen.getByRole('navigation', { name: 'groups of settings' });
/** The names of the groups in the column. */
const groupNames = () =>
  within(groupNav())
    .getAllByRole('link')
    .map((link) => link.textContent);

describe('settings page', () => {
  it('has the tabs Shared and Project and opens General of Shared by default', async () => {
    show(queueOf(), {}, '#settings');
    await screen.findByTestId('setting-max');
    const tabs = within(screen.getByRole('tablist', { name: 'level of settings' }));
    expect(tabs.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Shared', 'Project']);
    expect(tabs.getByRole('tab', { name: 'Shared' }).getAttribute('aria-selected')).toBe('true');
    expect(groupNames()).toEqual(GLOBAL_GROUPS);
    expect(groupNav().querySelector('[data-beta]')).toBeNull();
    expect(screen.queryByText('beta')).toBeNull();
    expect(
      within(groupNav()).getByRole('link', { name: 'General' }).getAttribute('aria-current'),
    ).toBe('page');
    await waitFor(() => expect(window.location.hash).toBe('#settings/global/general'));
    expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(screen.getByText(GLOBAL_FILE)).toBeTruthy();
  });

  it('leads the address of the removed specialist tags group to General', async () => {
    show(queueOf(), {}, '#settings/global/specialist-tags');
    await screen.findByTestId('setting-max');
    expect(
      within(groupNav()).getByRole('link', { name: 'General' }).getAttribute('aria-current'),
    ).toBe('page');
    expect(within(groupNav()).queryByRole('link', { name: 'Specialist tags' })).toBeNull();
  });

  it('leads the project address of the specialist tags to General of the project tab', async () => {
    show(queueOf(), {}, '#settings/project/specialist-tags');
    await screen.findByTestId('setting-max');
    expect(
      within(groupNav()).getByRole('link', { name: 'General' }).getAttribute('aria-current'),
    ).toBe('page');
  });

  it('has other groups on the Project tab and a selector of the project only there', async () => {
    show(queueOf(), {}, '#settings/project/general');
    await screen.findByTestId('setting-max');
    expect(groupNames()).toEqual(PROJECT_GROUPS);
    // a project chosen in the header: no select of the project here
    expect(screen.queryByRole('combobox', { name: 'Project' })).toBeNull();
    expect(screen.getByText(PROJECT_FILE)).toBeTruthy();
    cleanup();
    show(queueOf(), {}, '#settings/global/general');
    await screen.findByTestId('setting-max');
    expect(screen.queryByRole('combobox', { name: 'Project' })).toBeNull();
  });

  it.each([
    '#settings/global/general',
    '#settings/global/agents',
    '#settings/global/delivery',
    '#settings/global/system',
    '#settings/project/delivery',
  ])('shows a form and no table on the group %s', async (hash) => {
    show(queueOf(), {}, hash);
    await screen.findByRole('button', { name: 'Save' });
    expect(document.querySelector('table')).toBeNull();
  });

  it('opens a group by its address and shows only its fields', async () => {
    show(queueOf(), {}, '#settings/global/system');
    const port = await screen.findByTestId('setting-web.port');
    expect(within(port).getByLabelText<HTMLInputElement>('Port').value).toBe('7341');
    expect(port.textContent).toContain('default');
    expect(screen.queryByTestId('setting-max')).toBeNull();
  });

  it('opens General for a group the tab does not have', async () => {
    show(queueOf(), {}, '#settings/project/nope');
    await screen.findByTestId('setting-max');
    await waitFor(() => expect(window.location.hash).toBe('#settings/project/general'));
    cleanup();
    show(queueOf(), {}, '#settings/global/nope');
    await screen.findByTestId('setting-max');
    await waitFor(() => expect(window.location.hash).toBe('#settings/global/general'));
  });

  it('has the group Queue of the Shared tab with the mode and the limit of the machine', async () => {
    show(queueOf(), {}, '#settings/global/queue');
    const scope = await screen.findByTestId('setting-queue.scope');
    expect(scope.textContent).toContain('Mode');
    const max = screen.getByTestId('setting-queue.max');
    expect(within(max).getByLabelText<HTMLInputElement>('Agents at once').value).toBe('5');
    // The field limits both modes.
    expect(max.textContent).toContain('both queue modes');
    expect(max.textContent).not.toContain('settings.yaml');
    expect(max.textContent).not.toContain('global mode');
    expect(screen.queryByTestId('setting-max')).toBeNull();
    expect(
      within(groupNav()).getByRole('link', { name: 'Queue' }).getAttribute('aria-current'),
    ).toBe('page');
  });

  it('keeps the queue of the project on the Project tab', async () => {
    show(queueOf(), {}, '#settings/project/queue');
    await screen.findByLabelText('queue settings');
    expect(screen.queryByTestId('setting-queue.scope')).toBeNull();
  });

  it.each([
    ['#settings/delivery', '#settings/global/delivery'],
    ['#settings/web', '#settings/global/system'],
    ['#settings/naming', '#settings/global/general'],
    ['#settings/claude', '#settings/global/agents'],
    ['#settings/queue', '#settings/project/queue'],
    ['#specialists/_settings', '#settings/global/general'],
  ] as const)('leads the address %s of an earlier version to %s', async (old, now) => {
    show(queueOf(), {}, old);
    await screen.findByRole('navigation', { name: 'groups of settings' });
    await waitFor(() => expect(window.location.hash).toBe(now));
  });

  it.each([
    ['#settings/global/observers', 'Main', '#settings/global/observers/general'],
    ['#settings/global/observers/projects', 'Projects', '#settings/global/observers/projects'],
    ['#settings/global/observers/nope', 'Main', '#settings/global/observers/general'],
  ] as const)('opens the observers tab of the address %s', async (hash, tab, address) => {
    show(queueOf(), {}, hash);
    const tabs = await screen.findByRole('tablist', { name: 'observer settings' });
    expect(within(tabs).getByRole('tab', { name: tab }).getAttribute('aria-selected')).toBe('true');
    await waitFor(() => expect(window.location.hash).toBe(address));
  });

  it('changes the address when an observers tab is chosen', async () => {
    show(queueOf(), {}, '#settings/global/observers/general');
    // The tabs show before the settings load; take them once the form is there.
    await screen.findByLabelText('Workers');
    const tabs = screen.getByRole('tablist', { name: 'observer settings' });
    fireEvent.mouseDown(within(tabs).getByRole('tab', { name: 'Specialist' }));
    fireEvent.click(within(tabs).getByRole('tab', { name: 'Specialist' }));
    await waitFor(() => expect(window.location.hash).toBe('#settings/global/observers/specialist'));
  });

  it('shows the default on the Shared tab and where it comes from', async () => {
    show(queueOf(), {}, '#settings/global/general');
    const max = await screen.findByTestId('setting-max');
    expect(within(max).getByLabelText<HTMLInputElement>('Parallel groups').value).toBe('3');
    expect(max.textContent).toContain('default');
  });

  it('shows the shared level on Shared and the result on Project', async () => {
    const config = vi.fn(async () =>
      configView({
        settings: settingsOf({
          max: {
            path: 'max',
            value: 5,
            globalValue: 3,
            file: PROJECT_FILE,
            written: { project: 5 },
          },
        }),
      }),
    );
    show(queueOf(), { config }, '#settings/global/general');
    const max = await screen.findByTestId('setting-max');
    expect(within(max).getByLabelText<HTMLInputElement>('Parallel groups').value).toBe('3');
    cleanup();
    show(queueOf(), { config }, '#settings/project/general');
    const own = await screen.findByTestId('setting-max');
    expect(within(own).getByLabelText<HTMLInputElement>('Parallel groups').value).toBe('5');
    expect(own.textContent).toContain('set in the project');
    expect(within(own).getByRole('button', { name: 'Inherit' })).toBeTruthy();
  });

  it('marks a value inherited from the shared settings in the project', async () => {
    show(
      queueOf(),
      {
        config: vi.fn(async () =>
          configView({
            settings: settingsOf({
              max: { path: 'max', value: 7, file: GLOBAL_FILE, written: { global: 7 } },
            }),
          }),
        ),
      },
      '#settings/project/general',
    );
    const max = await screen.findByTestId('setting-max');
    expect(max.textContent).toContain('inherited from the shared settings');
    expect(within(max).queryByRole('button', { name: 'Inherit' })).toBeNull();
  });

  it('has no fields of the web panel and runtimes in the project', async () => {
    show(queueOf(), {}, '#settings/project/delivery');
    await screen.findByTestId('setting-delivery.mode');
    expect(screen.queryByTestId('setting-web.port')).toBeNull();
    expect(screen.queryByTestId('setting-runtimes.claude.command')).toBeNull();
  });

  it('explains when runtime and system settings take effect', async () => {
    show(queueOf(), {}, '#settings/global/runtimes/agy');
    await screen.findByTestId('setting-runtimes.agy.command');
    expect(screen.getByText(/before the next agent starts/)).toBeTruthy();
    expect(screen.getByText(/the daemon does not need a restart/)).toBeTruthy();
    cleanup();
    show(queueOf(), {}, '#settings/global/system');
    expect(await screen.findByRole('link', { name: 'System' })).toBeTruthy();
    expect(screen.getByText(/Changes take effect after the restart/)).toBeTruthy();
  });

  it('marks the group of a configuration error and shows the error in it', async () => {
    const config = vi.fn(async () =>
      configView({
        errors: [
          { file: PROJECT_FILE, path: 'swarm.delivery.keep', message: 'must be true or false' },
        ],
      }),
    );
    show(queueOf(), { config }, '#settings/global/general');
    const delivery = () => within(groupNav()).getByRole('link', { name: /^Delivery/ });
    await waitFor(() =>
      expect(within(delivery()).getByText('the group has configuration errors')).toBeTruthy(),
    );
    expect(within(groupNav()).getByRole('link', { name: 'General' }).textContent).toBe('General');
    fireEvent.click(delivery());
    const errors = await screen.findByRole('region', { name: 'configuration errors' });
    expect(within(errors).getByText('swarm.delivery.keep')).toBeTruthy();
    expect(
      within(screen.getByTestId('setting-delivery.keep')).getByText('must be true or false'),
    ).toBeTruthy();
  });

  it('shows the error of a specialist in General', async () => {
    show(
      queueOf(),
      {
        config: vi.fn(async () =>
          configView({
            errors: [{ file: PROJECT_FILE, path: 'swarm.specialists.coder.model', message: 'bad' }],
          }),
        ),
      },
      '#settings/global/general',
    );
    const errors = await screen.findByRole('region', { name: 'configuration errors' });
    expect(within(errors).getByText('swarm.specialists.coder.model')).toBeTruthy();
  });

  it('shows the catalog of tags in the Tags group', async () => {
    show(queueOf(), {}, '#settings/project/tags');
    expect(
      await screen.findByText(
        'The tags of the selected project. Every project has its own catalog.',
      ),
    ).toBeTruthy();
  });

  it('has no General settings entry in the list of specialists', async () => {
    show(queueOf(), {}, '#specialists');
    await screen.findByRole('list', { name: 'specialists' });
    expect(screen.queryByText('General settings')).toBeNull();
  });
});

describe('settings form', () => {
  const saveButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Save' });
  const toggleOf = (name: string) => screen.getByRole('switch', { name });

  it('writes several fields of a group in one request', async () => {
    const api = show(queueOf(), {}, '#settings/global/delivery');
    await screen.findByTestId('setting-delivery.mode');
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(toggleOf('Auto delivery'));
    fireEvent.click(toggleOf('Keep the result'));
    fireEvent.change(screen.getByLabelText('Commit message'), { target: { value: 'wip' } });
    fireEvent.change(screen.getByLabelText('Resolver rounds'), { target: { value: '5' } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.writeSettings).toHaveBeenCalledTimes(1));
    expect(api.writeSettings).toHaveBeenCalledWith(
      {
        'delivery.auto': false,
        'delivery.keep': true,
        'delivery.commit_message': 'wip',
        'delivery.resolver_rounds': 5,
      },
      'g1',
      'global',
    );
    await waitFor(() => expect(vi.mocked(api.config).mock.calls.length).toBeGreaterThan(1));
    await waitFor(() => expect(saveButton().disabled).toBe(true));
  });

  it('writes a choice and a specialist reference', async () => {
    const api = show(queueOf(), {}, '#settings/global/delivery');
    const mode = await screen.findByRole('combobox', { name: 'Delivery mode' });
    fireEvent.keyDown(mode, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('option', { name: 'Branch' }));
    const resolver = screen.getByRole('combobox', { name: 'Conflict resolver' });
    fireEvent.keyDown(resolver, { key: 'Enter' });
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'not set',
      'CODER',
    ]);
    fireEvent.click(screen.getByRole('option', { name: 'CODER' }));
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith(
        { 'delivery.mode': 'branch', 'delivery.resolver': 'coder' },
        'g1',
        'global',
      ),
    );
  });

  it('shows the name of a specialist in the choice and writes its slug', async () => {
    const config = vi.fn(async () =>
      configView({
        specialists: [
          specialistEntry('coder', {}, { name: 'Code author' }),
          specialistEntry('resolver', {}, { name: 'Conflict fixer' }),
        ],
        settings: settingsOf({
          'delivery.resolver': { path: 'delivery.resolver', value: 'resolver', written: {} },
        }),
      }),
    );
    const api = show(queueOf(), { config }, '#settings/global/delivery');
    const resolver = await screen.findByRole('combobox', { name: 'Conflict resolver' });
    expect(resolver.textContent).toContain('Conflict fixer');
    expect(resolver.textContent).not.toContain('resolver');
    fireEvent.keyDown(resolver, { key: 'Enter' });
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'not set',
      'Code author',
      'Conflict fixer',
    ]);
    fireEvent.click(screen.getByRole('option', { name: 'Code author' }));
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith(
        { 'delivery.resolver': 'coder' },
        'g1',
        'global',
      ),
    );
  });

  it('marks the specialists of the same name with their slugs', async () => {
    const config = vi.fn(async () =>
      configView({
        specialists: [
          specialistEntry('a', {}, { name: 'Review' }),
          specialistEntry('b', {}, { name: 'Review' }),
        ],
      }),
    );
    show(queueOf(), { config }, '#settings/global/delivery');
    const resolver = await screen.findByRole('combobox', { name: 'Conflict resolver' });
    fireEvent.keyDown(resolver, { key: 'Enter' });
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'not set',
      'Review (a)',
      'Review (b)',
    ]);
  });

  it('shows the name of a specialist in the commit message choice and writes its slug', async () => {
    const config = vi.fn(async () =>
      configView({
        specialists: [
          specialistEntry('coder', {}, { name: 'Code author' }),
          specialistEntry('writer', {}, { name: 'Commit author' }),
        ],
        settings: settingsOf({
          'delivery.message_specialist': {
            path: 'delivery.message_specialist',
            value: 'writer',
            written: {},
          },
        }),
      }),
    );
    const api = show(queueOf(), { config }, '#settings/global/delivery');
    const message = await screen.findByRole('combobox', { name: 'Message specialist' });
    expect(message.textContent).toContain('Commit author');
    expect(message.textContent).not.toContain('writer');
    fireEvent.keyDown(message, { key: 'Enter' });
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'not set',
      'Code author',
      'Commit author',
    ]);
    fireEvent.click(screen.getByRole('option', { name: 'Code author' }));
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith(
        { 'delivery.message_specialist': 'coder' },
        'g1',
        'global',
      ),
    );
  });

  it('discards the changes', async () => {
    const api = show(queueOf(), {}, '#settings/global/delivery');
    await screen.findByTestId('setting-delivery.mode');
    fireEvent.click(toggleOf('Keep the result'));
    expect(toggleOf('Keep the result').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(toggleOf('Keep the result').getAttribute('aria-checked')).toBe('false');
    expect(saveButton().disabled).toBe(true);
    expect(api.writeSettings).not.toHaveBeenCalled();
  });

  it('is no change when a field returns to its saved value', async () => {
    show(queueOf(), {}, '#settings/global/delivery');
    await screen.findByTestId('setting-delivery.mode');
    fireEvent.click(toggleOf('Keep the result'));
    fireEvent.click(toggleOf('Keep the result'));
    expect(saveButton().disabled).toBe(true);
  });

  it('validates JSON locally and writes a JSON object', async () => {
    const api = show(queueOf(), {}, '#settings/project/agents');
    const field = await screen.findByTestId('setting-opencode.overrides');
    const input = within(field).getByRole('textbox');
    fireEvent.change(input, { target: { value: '{ provider: }' } });
    fireEvent.click(saveButton());
    expect((await within(field).findByRole('alert')).textContent).toContain(
      'Enter a valid JSON object.',
    );
    expect(api.writeSettings).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '{"provider":{"local":{}}}' } });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith(
        { 'opencode.overrides': { provider: { local: {} } } },
        null,
        'project',
      ),
    );
  });

  it('writes a list of strings without the removed item', async () => {
    const config = vi.fn(async () =>
      configView({
        settings: settingsOf({
          'defaults.tools': {
            path: 'defaults.tools',
            value: ['Read', 'Edit'],
            written: { global: ['Read', 'Edit'] },
          },
        }),
      }),
    );
    const api = show(queueOf(), { config }, '#settings/global/agents');
    await screen.findByTestId('setting-defaults.tools');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Read' }));
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenLastCalledWith(
        { 'defaults.tools': ['Edit'] },
        'g1',
        'global',
      ),
    );
  });

  it('removes the key of a list of strings that became empty', async () => {
    const config = vi.fn(async () =>
      configView({
        settings: settingsOf({
          'defaults.tools': {
            path: 'defaults.tools',
            value: ['Read', 'Edit'],
            written: { global: ['Read', 'Edit'] },
          },
        }),
      }),
    );
    const api = show(queueOf(), { config }, '#settings/global/agents');
    await screen.findByTestId('setting-defaults.tools');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Read' }));
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenLastCalledWith(
        { 'defaults.tools': null },
        'g1',
        'global',
      ),
    );
  });

  it('does not treat clearing an inherited field of the project as a change', async () => {
    const config = vi.fn(async () =>
      configView({
        settings: settingsOf({
          'naming.model': {
            path: 'naming.model',
            value: 'haiku',
            written: { global: 'haiku' },
          },
        }),
      }),
    );
    const api = show(queueOf(), { config }, '#settings/project/general');
    fireEvent.click(await screen.findByRole('combobox', { name: 'Naming model' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Default' }));
    expect(saveButton().disabled).toBe(true);
    expect(api.writeSettings).not.toHaveBeenCalled();
  });

  it('removes the key of a cleared field', async () => {
    const api = show(queueOf(), {}, '#settings/global/general');
    fireEvent.click(await screen.findByRole('combobox', { name: 'Naming model' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Default' }));
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith({ 'naming.model': null }, 'g1', 'global'),
    );
  });

  it('shows nine fields of delivery with the additional prompts in their sections', async () => {
    show(queueOf(), {}, '#settings/global/delivery');
    await screen.findByTestId('setting-delivery.mode');
    expect(screen.getAllByTestId(/^setting-delivery\./)).toHaveLength(9);
    const sections = {
      'delivery.message_prompt': ['section-delivery-message', 'delivery.commit_message'],
      'delivery.resolver_prompt': ['section-delivery-conflicts', 'delivery.resolver'],
    } as const;
    for (const [path, [id, neighbour]] of Object.entries(sections)) {
      const field = screen.getByTestId(`setting-${path}`);
      expect(within(field).getByRole('textbox').tagName).toBe('TEXTAREA');
      const section = document.getElementById(id)?.closest('section');
      expect(section).toBeTruthy();
      expect(section?.contains(field)).toBe(true);
      expect(section?.contains(screen.getByTestId(`setting-${neighbour}`))).toBe(true);
    }
  });

  it('writes a two-line additional prompt of the resolver to the project file', async () => {
    const config = vi.fn(async () => configView({ settingsFiles: FILES }));
    const api = show(queueOf(), { config }, '#settings/project/delivery');
    const field = await screen.findByTestId('setting-delivery.resolver_prompt');
    fireEvent.change(within(field).getByRole('textbox'), { target: { value: 'Line 1\nLine 2' } });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith(
        { 'delivery.resolver_prompt': 'Line 1\nLine 2' },
        'p1',
        'project',
      ),
    );
  });

  it('removes the key of an additional prompt made of whitespace only', async () => {
    const config = vi.fn(async () =>
      configView({
        settingsFiles: FILES,
        settings: settingsOf({
          'delivery.message_prompt': {
            path: 'delivery.message_prompt',
            value: 'Be brief',
            file: PROJECT_FILE,
            written: { project: 'Be brief' },
          },
        }),
      }),
    );
    const api = show(queueOf(), { config }, '#settings/project/delivery');
    const field = await screen.findByTestId('setting-delivery.message_prompt');
    fireEvent.change(within(field).getByRole('textbox'), { target: { value: '  \n ' } });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith(
        { 'delivery.message_prompt': null },
        'p1',
        'project',
      ),
    );
  });

  it('shows the shared additional prompt as inherited on the project tab', async () => {
    const config = vi.fn(async () =>
      configView({
        settingsFiles: FILES,
        settings: settingsOf({
          'delivery.resolver_prompt': {
            path: 'delivery.resolver_prompt',
            value: 'Shared text',
            globalValue: 'Shared text',
            written: { global: 'Shared text' },
          },
        }),
      }),
    );
    show(queueOf(), { config }, '#settings/project/delivery');
    const field = await screen.findByTestId('setting-delivery.resolver_prompt');
    expect((within(field).getByRole('textbox') as HTMLTextAreaElement).value).toBe('Shared text');
    expect(within(field).getByText('inherited from the shared settings')).toBeTruthy();
    expect(within(field).queryByRole('button', { name: 'Inherit' })).toBeNull();
  });

  it('returns a field of the project to the shared value with Inherit', async () => {
    const config = vi.fn(async () =>
      configView({
        settingsFiles: FILES,
        settings: settingsOf({
          'delivery.keep': {
            path: 'delivery.keep',
            value: true,
            globalValue: false,
            file: PROJECT_FILE,
            written: { project: true },
          },
        }),
      }),
    );
    const api = show(queueOf(), { config }, '#settings/project/delivery');
    await screen.findByTestId('setting-delivery.keep');
    expect(toggleOf('Keep the result').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(
      within(screen.getByTestId('setting-delivery.keep')).getByRole('button', { name: 'Inherit' }),
    );
    expect((toggleOf('Keep the result') as HTMLButtonElement).disabled).toBe(true);
    expect(toggleOf('Keep the result').getAttribute('aria-checked')).toBe('false');
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith({ 'delivery.keep': null }, 'p1', 'project'),
    );
  });

  it('writes to the project file on the Project tab', async () => {
    const api = show(
      queueOf(),
      { config: vi.fn(async () => configView({ settingsFiles: FILES })) },
      '#settings/project/general',
    );
    fireEvent.change(await screen.findByLabelText('Parallel groups'), { target: { value: '4' } });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith({ max: 4 }, 'p1', 'project'),
    );
  });

  it('shows a conflict and reads the file again with Reload', async () => {
    const api = show(
      queueOf(),
      {
        writeSettings: vi.fn(async () => ({
          ok: false as const,
          reason: 'conflict' as const,
          message: 'settings.yaml was changed after it was read',
        })),
      },
      '#settings/global/delivery',
    );
    await screen.findByTestId('setting-delivery.mode');
    fireEvent.click(toggleOf('Keep the result'));
    fireEvent.click(saveButton());
    const alert = await screen.findByText(/was changed after it was read/);
    expect(toggleOf('Keep the result').getAttribute('aria-checked')).toBe('true');
    const reads = vi.mocked(api.config).mock.calls.length;
    fireEvent.click(
      within(alert.closest('[role="alert"]') as HTMLElement).getByRole('button', {
        name: 'Reload',
      }),
    );
    await waitFor(() => expect(vi.mocked(api.config).mock.calls.length).toBeGreaterThan(reads));
    await waitFor(() =>
      expect(toggleOf('Keep the result').getAttribute('aria-checked')).toBe('false'),
    );
  });

  it('shows the errors of validation at the fields', async () => {
    show(
      queueOf(),
      {
        writeSettings: vi.fn(async () => ({
          ok: false as const,
          reason: 'invalid' as const,
          errors: [
            { file: GLOBAL_FILE, path: 'swarm.max', message: 'must be an integer from 1 to 32' },
            { file: GLOBAL_FILE, path: 'swarm.specialists.x', message: 'elsewhere' },
          ],
        })),
      },
      '#settings/global/general',
    );
    fireEvent.change(await screen.findByLabelText('Parallel groups'), { target: { value: '99' } });
    fireEvent.click(saveButton());
    const max = await screen.findByTestId('setting-max');
    expect(await within(max).findByText('must be an integer from 1 to 32')).toBeTruthy();
    expect(screen.getByText(/elsewhere/)).toBeTruthy();
    expect(within(max).getByLabelText('Parallel groups').getAttribute('aria-invalid')).toBe('true');
  });

  it('puts the sections in cards, two in a row on a wide window', async () => {
    show(queueOf(), {}, '#settings/global/general');
    await screen.findByTestId('setting-max');
    const grid = screen.getByTestId('settings-sections');
    expect(grid.className).toContain('@3xl:grid-cols-2');
    expect(grid.parentElement?.className).toContain('@container');
    expect(
      within(grid)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(['Runs', 'Working copy', 'Naming']);
  });

  it('shows one runtime on its address with the names of the variables only', async () => {
    show(queueOf(), {}, '#settings/global/runtimes/claude');
    const env = await screen.findByTestId('setting-runtimes.claude.env');
    expect(env.textContent).toContain('ANTHROPIC_API_KEY');
    expect(env.textContent).toContain('value is hidden');
    expect(
      within(
        screen.getByTestId('setting-runtimes.claude.command'),
      ).getByLabelText<HTMLInputElement>('Command').value,
    ).toBe('claude');
    expect(screen.queryByRole('region', { name: 'OpenCode' })).toBeNull();
    expect(screen.queryByTestId('setting-runtimes.opencode.command')).toBeNull();
  });

  it('writes Antigravity command, arguments and a secret without showing the secret', async () => {
    const api = show(queueOf(), {}, '#settings/global/runtimes/agy');
    await screen.findByTestId('setting-runtimes.agy.env');
    const agy = within(screen.getByRole('region', { name: 'Antigravity CLI (agy)' }));
    expect(screen.queryByTestId('setting-runtimes.claude.command')).toBeNull();
    fireEvent.change(agy.getByLabelText('Command'), { target: { value: '/opt/agy' } });
    fireEvent.click(agy.getByRole('combobox', { name: 'Arguments' }));
    const args = await screen.findByRole('combobox', { name: 'Search in Arguments' });
    fireEvent.change(args, { target: { value: '--effort' } });
    fireEvent.keyDown(args, { key: 'Enter' });
    fireEvent.change(args, { target: { value: 'high' } });
    fireEvent.keyDown(args, { key: 'Enter' });
    fireEvent.change(agy.getByLabelText('Variable name of agy'), {
      target: { value: 'GEMINI_API_KEY' },
    });
    fireEvent.change(agy.getByLabelText('Variable value of agy'), { target: { value: 'secret' } });
    fireEvent.click(agy.getByRole('button', { name: 'Add variable' }));
    expect(document.body.innerHTML).not.toContain('secret');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith(
        {
          'runtimes.agy.command': '/opt/agy',
          'runtimes.agy.args': ['--effort', 'high'],
          'runtimes.agy.env.GEMINI_API_KEY': 'secret',
        },
        'g1',
        'global',
      ),
    );
  });

  it('adds, replaces and deletes variables with values only on write', async () => {
    const api = show(queueOf(), {}, '#settings/global/runtimes/claude');
    await screen.findByTestId('setting-runtimes.claude.env');
    const claude = within(screen.getByRole('region', { name: 'Claude' }));
    fireEvent.change(claude.getByLabelText('Variable name of claude'), {
      target: { value: 'NEW_KEY' },
    });
    fireEvent.change(claude.getByLabelText('Variable value of claude'), {
      target: { value: 's3cret' },
    });
    fireEvent.click(claude.getByRole('button', { name: 'Add variable' }));
    expect(claude.getByText('will be added')).toBeTruthy();
    fireEvent.click(claude.getByRole('button', { name: /^Replace value ANTHROPIC_API_KEY/ }));
    fireEvent.change(claude.getByLabelText('New value of ANTHROPIC_API_KEY'), {
      target: { value: 'fresh' },
    });
    expect(document.body.innerHTML).not.toContain('s3cret');
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith(
        {
          'runtimes.claude.env.NEW_KEY': 's3cret',
          'runtimes.claude.env.ANTHROPIC_API_KEY': 'fresh',
        },
        'g1',
        'global',
      ),
    );
  });

  it('deletes a variable and can undo it', async () => {
    const api = show(queueOf(), {}, '#settings/global/runtimes/claude');
    await screen.findByTestId('setting-runtimes.claude.env');
    const claude = within(screen.getByRole('region', { name: 'Claude' }));
    fireEvent.click(claude.getByRole('button', { name: /^Delete ANTHROPIC_API_KEY/ }));
    expect(claude.getByText('will be deleted')).toBeTruthy();
    fireEvent.click(claude.getByRole('button', { name: /^Undo ANTHROPIC_API_KEY/ }));
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(claude.getByRole('button', { name: /^Delete ANTHROPIC_API_KEY/ }));
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith(
        { 'runtimes.claude.env.ANTHROPIC_API_KEY': null },
        'g1',
        'global',
      ),
    );
  });

  it('refuses a name that is not a variable name', async () => {
    show(queueOf(), {}, '#settings/global/runtimes/claude');
    await screen.findByTestId('setting-runtimes.claude.env');
    const claude = within(screen.getByRole('region', { name: 'Claude' }));
    fireEvent.change(claude.getByLabelText('Variable name of claude'), {
      target: { value: '1BAD' },
    });
    expect(claude.getByText('Not a valid variable name.')).toBeTruthy();
    expect(claude.getByRole<HTMLButtonElement>('button', { name: 'Add variable' }).disabled).toBe(
      true,
    );
  });

  it('shows the runtime off with a mark and writes only its switch', async () => {
    let written = false;
    const api = show(
      queueOf(),
      {
        config: vi.fn(async () =>
          configView({
            settings: settingsOf(
              written
                ? {
                    'runtimes.opencode.enabled': { path: 'runtimes.opencode.enabled', value: true },
                  }
                : {},
            ),
          }),
        ),
        writeSettings: vi.fn(async () => {
          written = true;
          return { ok: true as const, revision: 'g2', file: '/xdg/aip/settings.yaml' };
        }),
      },
      '#settings/global/runtimes/opencode',
    );
    await screen.findByTestId('setting-runtimes.opencode.enabled');
    const opencode = within(screen.getByRole('region', { name: 'OpenCode' }));
    expect(opencode.getByRole('switch', { name: 'Enabled' }).getAttribute('aria-checked')).toBe(
      'false',
    );
    expect(opencode.getByText('(off)')).toBeTruthy();
    // the switch is the first field of the card
    expect(opencode.getAllByTestId(/^setting-/)[0]?.dataset.testid).toBe(
      'setting-runtimes.opencode.enabled',
    );
    fireEvent.click(opencode.getByRole('switch', { name: 'Enabled' }));
    expect(opencode.queryByText('(off)')).toBeNull();
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith(
        { 'runtimes.opencode.enabled': true },
        'g1',
        'global',
      ),
    );
    // the list reads the configuration again: the record is no longer dimmed
    const list = within(await screen.findByRole('region', { name: 'Runtimes' }));
    await waitFor(() => {
      const record = list.getByRole('button', { name: /OpenCode/ });
      expect(record.textContent).toContain('Enabled');
      expect(record.className).not.toContain('opacity-60');
    });
  });

  it('adds two variables in a row, one by Enter and one by the button', async () => {
    const api = show(queueOf(), {}, '#settings/global/runtimes/claude');
    await screen.findByTestId('setting-runtimes.claude.env');
    const claude = within(screen.getByRole('region', { name: 'Claude' }));
    expect(claude.getByText('Name')).toBeTruthy();
    expect(claude.getByText('Value')).toBeTruthy();
    expect(claude.getByText(/several variables/)).toBeTruthy();
    const nameField = () => claude.getByLabelText<HTMLInputElement>('Variable name of claude');
    fireEvent.change(nameField(), { target: { value: 'A_ONE' } });
    fireEvent.change(claude.getByLabelText('Variable value of claude'), { target: { value: '1' } });
    // the pair is a draft already
    expect(saveButton().disabled).toBe(false);
    expect(fireEvent.keyDown(nameField(), { key: 'Enter' })).toBe(false);
    expect(claude.getByText('A_ONE')).toBeTruthy();
    expect(nameField().value).toBe('');
    expect(document.activeElement).toBe(nameField());
    fireEvent.change(nameField(), { target: { value: 'B_TWO' } });
    fireEvent.change(claude.getByLabelText('Variable value of claude'), { target: { value: '2' } });
    fireEvent.click(claude.getByRole('button', { name: 'Add variable' }));
    expect(claude.getByText('B_TWO')).toBeTruthy();
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith(
        { 'runtimes.claude.env.A_ONE': '1', 'runtimes.claude.env.B_TWO': '2' },
        'g1',
        'global',
      ),
    );
    expect(document.body.innerHTML).not.toContain('>2<');
  });

  it('saves a pair that was typed but not added, and drops the old name on a rename', async () => {
    const api = show(queueOf(), {}, '#settings/global/runtimes/claude');
    await screen.findByTestId('setting-runtimes.claude.env');
    const claude = within(screen.getByRole('region', { name: 'Claude' }));
    const name = claude.getByLabelText('Variable name of claude');
    fireEvent.change(name, { target: { value: 'TOK' } });
    fireEvent.change(name, { target: { value: 'TOKEN' } });
    fireEvent.change(claude.getByLabelText('Variable value of claude'), {
      target: { value: 'x' },
    });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith(
        { 'runtimes.claude.env.TOKEN': 'x' },
        'g1',
        'global',
      ),
    );
  });

  it('clears the row of a variable on «Discard»', async () => {
    show(queueOf(), {}, '#settings/global/runtimes/claude');
    await screen.findByTestId('setting-runtimes.claude.env');
    const claude = within(screen.getByRole('region', { name: 'Claude' }));
    fireEvent.change(claude.getByLabelText('Variable name of claude'), {
      target: { value: 'TMP' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() =>
      expect(claude.getByLabelText<HTMLInputElement>('Variable name of claude').value).toBe(''),
    );
    expect(saveButton().disabled).toBe(true);
  });

  it('asks before leaving a group with unsaved changes', async () => {
    show(queueOf(), {}, '#settings/global/delivery');
    await screen.findByTestId('setting-delivery.mode');
    fireEvent.click(toggleOf('Keep the result'));
    fireEvent.click(within(groupNav()).getByRole('link', { name: 'General' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Leave without saving?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));
    expect(window.location.hash).toBe('#settings/global/delivery');
    fireEvent.click(within(groupNav()).getByRole('link', { name: 'General' }));
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Leave' }),
    );
    await waitFor(() => expect(window.location.hash).toBe('#settings/global/general'));
  });

  it('asks before leaving for the other tab and not when nothing changed', async () => {
    show(queueOf(), {}, '#settings/global/delivery');
    await screen.findByTestId('setting-delivery.mode');
    fireEvent.click(screen.getByRole('tab', { name: 'Project' }));
    await waitFor(() => expect(window.location.hash).toBe('#settings/project/delivery'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(toggleOf('Keep the result'));
    fireEvent.click(screen.getByRole('tab', { name: 'Shared' }));
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
  });
});

describe('group Runtimes', () => {
  // the list on the left; while no runtime is open the overview is the second region
  const listOf = async () =>
    within((await screen.findAllByRole('region', { name: 'Runtimes' }))[0]!);
  const overrides = (extra = {}) =>
    ({
      config: vi.fn(async () =>
        configView({
          settings: settingsOf({
            'runtimes.claude.enabled': { path: 'runtimes.claude.enabled', value: true },
            ...extra,
          }),
        }),
      ),
    }) as never;

  it('lists the seven runtimes with their state and dims the disabled ones', async () => {
    show(queueOf(), overrides(), '#settings/global/runtimes');
    const list = await listOf();
    const records = list.getAllByRole('button');
    expect(records).toHaveLength(7);
    const claude = list.getByRole('button', { name: /Claude/ });
    expect(claude.textContent).toContain('Claude');
    expect(claude.textContent).toContain('claude');
    expect(claude.textContent).toContain('Enabled');
    expect(claude.className).not.toContain('opacity-60');
    const codex = list.getByRole('button', { name: /Codex CLI/ });
    expect(codex.textContent).toContain('Disabled');
    expect(codex.className).toContain('opacity-60');
    expect(screen.getByRole('searchbox', { name: 'Search runtimes' })).toBeTruthy();
  });

  it('shows the overview with a hint, no form and no table', async () => {
    show(queueOf(), overrides(), '#settings/global/runtimes');
    await listOf();
    expect(screen.getByText('Choose a runtime to change its settings')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(document.querySelector('table')).toBeNull();
    expect(screen.getAllByText('Variables')).toHaveLength(1);
  });

  it('shows only the number of variables in the overview, never a value', async () => {
    show(queueOf(), overrides(), '#settings/global/runtimes');
    const list = await listOf();
    expect(list.queryAllByLabelText('Variables')).toHaveLength(0);
    const overview = within(screen.getAllByRole('region', { name: 'Runtimes' })[1] as HTMLElement);
    const claude = overview.getByRole('button', { name: /Claude/ });
    expect(within(claude).getByLabelText('Variables').textContent).toBe('1');
    expect(document.body.innerHTML).not.toContain('secret');
  });

  it('opens a runtime from the list and changes the address', async () => {
    show(queueOf(), overrides(), '#settings/global/runtimes');
    const list = await listOf();
    fireEvent.click(list.getByRole('button', { name: /OpenCode/ }));
    await waitFor(() => expect(window.location.hash).toBe('#settings/global/runtimes/opencode'));
    expect(await screen.findByRole('region', { name: 'OpenCode' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Claude' })).toBeNull();
    expect(
      (await listOf()).getByRole('button', { name: /OpenCode/ }).getAttribute('aria-current'),
    ).toBe('true');
  });

  it('opens a runtime by a link', async () => {
    show(queueOf(), overrides(), '#settings/global/runtimes/agy');
    expect(await screen.findByRole('region', { name: 'Antigravity CLI (agy)' })).toBeTruthy();
    expect(
      (await listOf()).getByRole('button', { name: /Antigravity/ }).getAttribute('aria-current'),
    ).toBe('true');
  });

  it('shows the overview for an unknown runtime', async () => {
    show(queueOf(), overrides(), '#settings/global/runtimes/nope');
    await listOf();
    expect(screen.getByText('Choose a runtime to change its settings')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('filters only the list by the search', async () => {
    show(queueOf(), overrides(), '#settings/global/runtimes');
    const list = await listOf();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search runtimes' }), {
      target: { value: 'code' },
    });
    expect(list.getAllByRole('button').map((button) => button.textContent)).toEqual([
      expect.stringContaining('OpenCode'),
      expect.stringContaining('Codex CLI'),
      expect.stringContaining('Kilo Code CLI'),
    ]);
    const overview = within(screen.getAllByRole('region', { name: 'Runtimes' })[1] as HTMLElement);
    expect(overview.getAllByRole('button')).toHaveLength(7);
  });

  it('keeps the page and the draft when the user stays', async () => {
    show(queueOf(), overrides(), '#settings/global/runtimes/claude');
    await screen.findByTestId('setting-runtimes.claude.command');
    const command = () =>
      within(
        screen.getByTestId('setting-runtimes.claude.command'),
      ).getByLabelText<HTMLInputElement>('Command');
    fireEvent.change(command(), { target: { value: '/opt/claude' } });
    fireEvent.click((await listOf()).getByRole('button', { name: /Codex CLI/ }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));
    expect(window.location.hash).toBe('#settings/global/runtimes/claude');
    expect(command().value).toBe('/opt/claude');
    fireEvent.click((await listOf()).getByRole('button', { name: /Codex CLI/ }));
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Leave' }),
    );
    await waitFor(() => expect(window.location.hash).toBe('#settings/global/runtimes/codex'));
  });
});

describe('project of the settings', () => {
  const APP = '/work/app';
  const LIB = '/work/lib';
  const entry = (path: string) => ({
    path,
    displayPath: path,
    addedAt: 1,
    enabled: true,
    unfinished: 0,
    waiting: 0,
    queued: 0,
  });

  function open(hash: string, repositories = [entry(APP), entry(LIB)]) {
    const api = show(queueOf({ repository: APP }), {}, hash);
    act(() => {
      stream().open();
      stream().send({
        event: 'snapshot',
        seq: 1,
        runs: [],
        queues: [queueOf({ repository: APP }), queueOf({ repository: LIB })],
        repositories,
      });
    });
    return api;
  }

  /** Waits until the selector shows a project and opens the list; returns the other project. */
  async function openOther() {
    const select = await screen.findByRole('combobox', { name: 'Project' });
    await waitFor(() => expect(select.textContent).toMatch(/app|lib/));
    const other = select.textContent?.includes('app') ? 'lib' : 'app';
    return {
      other: other === 'lib' ? LIB : APP,
      choose: async () => {
        fireEvent.keyDown(select, { key: 'Enter' });
        fireEvent.click(await screen.findByRole('option', { name: other }));
      },
    };
  }

  afterEach(() => window.localStorage.removeItem('aip.web.projects.all'));

  it('shows the settings of another project when it is chosen', async () => {
    window.localStorage.setItem('aip.web.projects.all', 'true');
    const api = open('#settings/project/general');
    await screen.findByTestId('setting-max');
    const { other, choose } = await openOther();
    await choose();
    await waitFor(() => expect(api.calls).toContainEqual(['config', other]));
    expect(window.location.hash).toBe('#settings/project/general');
  });

  it('changes the last chosen project and keeps the mode «All projects»', async () => {
    window.localStorage.setItem('aip.web.projects.all', 'true');
    const api = open('#settings/project/general');
    await screen.findByTestId('setting-max');
    const { other, choose } = await openOther();
    await choose();
    await waitFor(() => expect(api.calls).toContainEqual(['config', other]));
    expect(window.localStorage.getItem('aip.web.repository')).toBe(JSON.stringify(other));
    expect(window.localStorage.getItem('aip.web.projects.all')).toBe('true');
    window.localStorage.removeItem('aip.web.projects.all');
  });

  it('asks about unsaved changes when the project is changed', async () => {
    window.localStorage.setItem('aip.web.projects.all', 'true');
    const api = open('#settings/project/general');
    const { other, choose } = await openOther();
    fireEvent.change(await screen.findByLabelText('Parallel groups'), { target: { value: '9' } });
    await choose();
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));
    expect(api.calls).not.toContainEqual(['config', other]);
  });

  it('says there is no project while the list of repositories is empty', async () => {
    show(queueOf(), {}, '#settings/project/general');
    expect(
      await screen.findByText('No repositories yet: add one in the repository menu.'),
    ).toBeTruthy();
  });
});

describe('settings target block', () => {
  const target = () => screen.getByRole('region', { name: 'Where the settings are saved' });

  it('holds the project, its path and the file under the tabs of Project', async () => {
    show(queueOf(), {}, '#settings/project/general');
    await screen.findByTestId('setting-max');
    const block = within(target());
    expect(block.queryByRole('combobox', { name: 'Project' })).toBeNull();
    expect(block.getByText('/repo')).toBeTruthy();
    expect(block.getByText('Saved to')).toBeTruthy();
    expect(block.getByText(PROJECT_FILE)).toBeTruthy();
    const tabs = within(screen.getByRole('tablist', { name: 'level of settings' }));
    expect(tabs.queryByRole('combobox')).toBeNull();
    expect(tabs.queryByText(PROJECT_FILE)).toBeNull();
  });

  it('aligns the path with the label and truncates it', async () => {
    show(queueOf(), {}, '#settings/project/general');
    await screen.findByTestId('setting-max');
    const path = within(target()).getByText(PROJECT_FILE);
    expect(path.className).toContain('truncate');
    expect(path.getAttribute('title')).toBe(PROJECT_FILE);
    expect(path.parentElement?.className).toContain('sm:justify-end');
    expect(within(target()).getByText('Saved to').parentElement).toBe(path.parentElement);
  });

  it('shows the shared file and the note on Shared', async () => {
    show(queueOf(), {}, '#settings/global/delivery');
    await screen.findByRole('region', { name: 'Where the settings are saved' });
    const block = within(target());
    expect(block.getByText(GLOBAL_FILE)).toBeTruthy();
    expect(block.getByText('Applies to every repository').parentElement).toBe(
      block.getByText(GLOBAL_FILE).parentElement,
    );
    expect(block.queryByRole('combobox')).toBeNull();
  });

  it('shows no file in the Queue group', async () => {
    show(queueOf(), {}, '#settings/project/queue');
    await screen.findByRole('region', { name: 'queue settings' });
    expect(within(target()).queryByText('Saved to')).toBeNull();
  });

  it('shows the project and no file in the Tags group of Project', async () => {
    show(queueOf(), {}, '#settings/project/tags');
    await screen.findByRole('region', { name: 'Regular tags' });
    expect(within(target()).queryByRole('combobox', { name: 'Project' })).toBeNull();
    expect(within(target()).getByText('/repo')).toBeTruthy();
    expect(within(target()).queryByText('Saved to')).toBeNull();
  });

  it('leads the former shared address of the tags to the Project tab', async () => {
    show(queueOf(), {}, '#settings/global/tags');
    await screen.findByRole('region', { name: 'Regular tags' });
    await waitFor(() => expect(window.location.hash).toBe('#settings/project/tags'));
  });

  it('shows only the note and no groups without repositories', async () => {
    show(
      queueOf(),
      { queue: vi.fn(async () => Promise.reject(new Error('none'))) },
      '#settings/project/general',
    );
    await screen.findByText('No repositories yet: add one in the repository menu.');
    expect(within(target()).getByText(/No repositories yet/)).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'groups of settings' })).toBeNull();
  });
});

describe('system group', () => {
  const flush = (ms = 0) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  /** The state the fake panel answers; the page can mount again, so the tests change it by hand. */
  let current = systemView();
  let down = false;
  const system = () =>
    vi.fn(async () => {
      if (down) throw new Error('down');
      return current;
    });
  const mountSystem = async (overrides: Parameters<typeof fakeApi>[0] = {}) => {
    current = systemView();
    down = false;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = show(queueOf(), { system: system(), ...overrides }, '#settings/system');
    await screen.findByRole('region', { name: 'Daemon' });
    return api;
  };
  const daemonOf = (patch: Partial<ReturnType<typeof systemView>['daemon']>) => ({
    ...systemView().daemon,
    ...patch,
  });
  const card = (name: string) => within(screen.getByRole('region', { name }));
  const click = (name: string, button: string) =>
    act(async () => {
      fireEvent.click(card(name).getByRole('button', { name: button }));
    });
  const confirmIn = async (label: string) => {
    const dialog = await screen.findByRole('alertdialog');
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: label }));
    });
  };

  it('shows the cards of the daemon and the panel without the token', async () => {
    await mountSystem();
    const daemon = card('Daemon');
    expect(daemon.getByText('Running')).toBeTruthy();
    expect(daemon.getByText('100')).toBeTruthy();
    expect(daemon.getByText('1.2.3')).toBeTruthy();
    expect(daemon.getByText('abc123')).toBeTruthy();
    expect(daemon.getByText('Idle')).toBeTruthy();
    expect(daemon.getByText('/state/daemon.log')).toBeTruthy();
    const web = card('Web panel');
    expect(web.getByText('http://127.0.0.1:7341/')).toBeTruthy();
    expect(web.getByText('token')).toBeTruthy();
    expect(document.body.innerHTML).not.toContain('token=');
  });

  it('shows the network card with the problem, and updates it on the network event', async () => {
    current = systemView({
      network: {
        state: 'down',
        problem: 'interface wt0 is down',
        checkedAt: new Date(2026, 0, 1, 10, 5).getTime(),
        since: new Date(2026, 0, 1, 10, 0).getTime(),
        proxy: 'http://proxy.local:3128',
      },
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show(queueOf(), { system: vi.fn(async () => current) }, '#settings/system');
    await screen.findByRole('region', { name: 'Daemon' });
    const network = card('Network state');
    expect(network.getByText('Unavailable')).toBeTruthy();
    expect(network.getByText('interface wt0 is down')).toBeTruthy();
    expect(network.getByText('10:00')).toBeTruthy();
    expect(network.getByText('http://proxy.local:3128')).toBeTruthy();
    act(() =>
      stream().send({
        event: 'network',
        seq: 5,
        network: { state: 'up', problem: null, checkedAt: 1, since: 2, proxy: null },
      }),
    );
    await waitFor(() => expect(card('Network state').getByText('Available')).toBeTruthy());
    expect(card('Network state').queryByText('interface wt0 is down')).toBeNull();
  });

  it('shows the network form with the defaults and the note on when it applies', async () => {
    show(queueOf(), {}, '#settings/global/system');
    const enabled = await screen.findByTestId('setting-network.enabled');
    expect(enabled.textContent).toContain('without restarting the daemon');
    expect(enabled.textContent).toContain('agents do not start');
    const interval = await screen.findByTestId('setting-network.interval');
    expect(within(interval).getByLabelText<HTMLInputElement>('Interval').value).toBe('30');
    expect(interval.textContent).toContain('default');
    expect(
      within(await screen.findByTestId('setting-network.targets')).getByText(
        'https://api.anthropic.com',
      ),
    ).toBeTruthy();
  });

  it('shows default attachment storage and locks S3 fields until S3 is chosen', async () => {
    show(queueOf(), {}, '#settings/global/system');
    const storage = await screen.findByTestId('setting-attachments.storage');
    expect(within(storage).getByRole('combobox', { name: 'Storage' }).textContent).toBe(
      'Local folder',
    );
    expect(storage.textContent).toContain('default');
    const bucket = screen.getByTestId('setting-attachments.s3.bucket');
    expect(within(bucket).getByLabelText<HTMLInputElement>('Bucket').disabled).toBe(true);
    const region = screen.getByTestId('setting-attachments.s3.region');
    expect(within(region).getByLabelText<HTMLInputElement>('Region').value).toBe('us-east-1');
    expect(region.textContent).toContain('default');
    expect(
      within(screen.getByTestId('setting-attachments.s3.prefix')).getByLabelText<HTMLInputElement>(
        'Prefix',
      ).value,
    ).toBe('aip/attachments/');
    expect(
      screen.getByRole('switch', { name: 'Path-style addressing' }).getAttribute('aria-checked'),
    ).toBe('false');
    for (const path of ['region', 'endpoint', 'prefix']) {
      expect(
        screen.getByTestId(`setting-attachments.s3.${path}`).querySelector('input')?.disabled,
      ).toBe(true);
    }
    expect(
      screen.getByRole('switch', { name: 'Path-style addressing' }).hasAttribute('disabled'),
    ).toBe(true);

    fireEvent.click(within(storage).getByRole('combobox', { name: 'Storage' }));
    fireEvent.click(screen.getByRole('option', { name: 'S3' }));
    await waitFor(() =>
      expect(within(bucket).getByLabelText<HTMLInputElement>('Bucket').disabled).toBe(false),
    );
    for (const path of ['region', 'endpoint', 'prefix']) {
      expect(
        screen.getByTestId(`setting-attachments.s3.${path}`).querySelector('input')?.disabled,
      ).toBe(false);
    }
    expect(
      screen.getByRole('switch', { name: 'Path-style addressing' }).hasAttribute('disabled'),
    ).toBe(false);
    expect(
      await screen.findByText(
        'S3 credentials are not set in the daemon environment: new attachments will not be saved',
      ),
    ).toBeTruthy();
  });

  it('does not offer attachment settings on the project tab', async () => {
    show(queueOf(), {}, '#settings/project/general');
    await screen.findByTestId('settings-sections');
    expect(screen.queryByTestId('setting-attachments.storage')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Attachments' })).toBeNull();
  });

  it('shows only whether the daemon has S3 credentials, not their values', async () => {
    await mountSystem({
      system: vi.fn(async () => systemView({ attachments: { s3Credentials: true } })),
    });
    const attachments = card('Attachment storage status');
    expect(attachments.getByText(/: Set$/)).toBeTruthy();
    expect(attachments.queryByRole('alert')).toBeNull();
    expect(attachments.getByText(/AWS_ACCESS_KEY_ID/)).toBeTruthy();
  });

  it('reads the state again every 3 seconds and shows the daemon as busy', async () => {
    await mountSystem();
    current = systemView({ daemon: daemonOf({ busy: true }) });
    expect(card('Daemon').getByText('Idle')).toBeTruthy();
    await flush(3100);
    expect(card('Daemon').getByText('Busy')).toBeTruthy();
  });

  it('says there is no connection when the panel does not answer', async () => {
    await mountSystem();
    down = true;
    await flush(3100);
    expect(screen.getByText('No connection to the panel')).toBeTruthy();
    expect(card('Daemon').getByText('Running')).toBeTruthy();
  });

  it('warns about builds that differ', async () => {
    current = systemView({ daemon: daemonOf({ mismatch: 'daemon' }) });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show(queueOf(), { system: vi.fn(async () => current) }, '#settings/system');
    await screen.findByText(/older build than the panel/);
  });

  it('restarts the panel after a confirmation and waits until it answers', async () => {
    const api = await mountSystem();
    await click('Web panel', 'Restart panel');
    expect(api.restartWeb).not.toHaveBeenCalled();
    await confirmIn('Restart');
    expect(api.restartWeb).toHaveBeenCalledTimes(1);
    down = true;
    expect(card('Web panel').getByRole('button', { name: 'Restarting…' })).toBeTruthy();
    expect(
      card('Daemon').getByRole<HTMLButtonElement>('button', { name: 'Restart daemon' }).disabled,
    ).toBe(true);
    await flush(1000);
    expect(card('Web panel').getByRole('button', { name: 'Restarting…' })).toBeTruthy();
    down = false;
    await flush(1000);
    expect(card('Web panel').getByRole('button', { name: 'Restart panel' })).toBeTruthy();
    expect(screen.queryByText(/did not come back/)).toBeNull();
  });

  it('does not restart anything when the confirmation is declined', async () => {
    const api = await mountSystem();
    await click('Web panel', 'Restart panel');
    const dialog = await screen.findByRole('alertdialog');
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    });
    expect(api.restartWeb).not.toHaveBeenCalled();
  });

  it('cannot restart a panel started by aip web', async () => {
    current = systemView({ web: { ...systemView().web, servedBy: 'standalone' } });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show(queueOf(), { system: vi.fn(async () => current) }, '#settings/system');
    await screen.findByText(/started by the aip web command/);
    expect(
      card('Web panel').getByRole<HTMLButtonElement>('button', { name: 'Restart panel' }).disabled,
    ).toBe(true);
    expect(
      card('Daemon').getByRole<HTMLButtonElement>('button', { name: 'Restart daemon' }).disabled,
    ).toBe(true);
  });

  it('gives up after 30 seconds and points to the log', async () => {
    await mountSystem();
    await click('Web panel', 'Restart panel');
    await confirmIn('Restart');
    down = true;
    await flush(31_000);
    expect(screen.getByText(/did not come back within 30 seconds/).textContent).toContain(
      '/state/daemon.log',
    );
    expect(card('Web panel').getByRole('button', { name: 'Restart panel' })).toBeTruthy();
  });

  it('restarts an idle daemon and waits for a new pid', async () => {
    const api = await mountSystem();
    await click('Daemon', 'Restart daemon');
    await confirmIn('Restart');
    expect(api.restartDaemon).toHaveBeenCalledWith(false);
    await flush(1000);
    expect(card('Daemon').getByRole('button', { name: 'Restarting…' })).toBeTruthy();
    current = systemView({ daemon: daemonOf({ pid: 200 }) });
    await flush(1000);
    expect(card('Daemon').getByRole('button', { name: 'Restart daemon' })).toBeTruthy();
    expect(card('Daemon').getByText('200')).toBeTruthy();
  });

  it('asks again for a busy daemon and restarts it with force', async () => {
    const restartDaemon = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(409, 'agents are running', 'daemon_busy'))
      .mockResolvedValue(undefined);
    const api = await mountSystem({ restartDaemon });
    current = systemView({ daemon: daemonOf({ busy: true }) });
    await click('Daemon', 'Restart daemon');
    await confirmIn('Restart');
    expect(api.restartDaemon).toHaveBeenLastCalledWith(false);
    const busy = await screen.findByRole('alertdialog');
    expect(within(busy).getByText('Agents are running')).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(busy).getByRole('button', { name: 'Restart, stopping the agents' }));
    });
    expect(api.restartDaemon).toHaveBeenLastCalledWith(true);
    current = systemView({ daemon: daemonOf({ pid: 300 }) });
    await flush(1000);
    expect(card('Daemon').getByText('300')).toBeTruthy();
  });

  it('leaves a busy daemon alone when the person does not override', async () => {
    const restartDaemon = vi
      .fn()
      .mockRejectedValue(new ApiError(409, 'agents are running', 'daemon_busy'));
    const api = await mountSystem({ restartDaemon });
    await click('Daemon', 'Restart daemon');
    await confirmIn('Restart');
    const busy = await screen.findByRole('alertdialog');
    await act(async () => {
      fireEvent.click(within(busy).getByRole('button', { name: 'Cancel' }));
    });
    expect(api.restartDaemon).toHaveBeenCalledTimes(1);
    expect(card('Daemon').getByRole('button', { name: 'Restart daemon' })).toBeTruthy();
  });

  it('stops the daemon after a confirmation and waits until a stand-in reports it stopped', async () => {
    const api = await mountSystem();
    expect(card('Daemon').queryByRole('button', { name: 'Start daemon' })).toBeNull();
    await click('Daemon', 'Stop daemon');
    expect(api.stopDaemon).not.toHaveBeenCalled();
    await confirmIn('Stop daemon');
    expect(api.stopDaemon).toHaveBeenCalledWith(false);
    down = true;
    await flush(1000);
    expect(card('Daemon').getByRole('button', { name: 'Stopping…' })).toBeTruthy();
    current = systemView({
      daemon: daemonOf({ running: false, pid: null, busy: null }),
      web: { ...systemView().web, servedBy: 'standby' },
    });
    down = false;
    await flush(1000);
    expect(card('Daemon').getByText('Not running')).toBeTruthy();
    expect(card('Daemon').queryByRole('button', { name: 'Restart daemon' })).toBeNull();
    expect(card('Daemon').queryByRole('button', { name: 'Stop daemon' })).toBeNull();
    expect(
      card('Daemon').getByRole<HTMLButtonElement>('button', { name: 'Start daemon' }).disabled,
    ).toBe(false);
    expect(
      card('Web panel').getByRole<HTMLButtonElement>('button', { name: 'Restart panel' }).disabled,
    ).toBe(true);
    expect(screen.getByText(/served by a stand-in process/)).toBeTruthy();
  });

  it('asks again for a busy daemon and stops it with force', async () => {
    const stopDaemon = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(409, 'agents are running', 'daemon_busy'))
      .mockResolvedValue(undefined);
    const api = await mountSystem({ stopDaemon });
    await click('Daemon', 'Stop daemon');
    await confirmIn('Stop daemon');
    const busy = await screen.findByRole('alertdialog');
    await act(async () => {
      fireEvent.click(within(busy).getByRole('button', { name: 'Stop, stopping the agents' }));
    });
    expect(api.stopDaemon).toHaveBeenLastCalledWith(true);
  });

  it('starts the daemon from a stand-in panel without asking and waits for the daemon to serve it', async () => {
    const api = await mountSystem();
    current = systemView({
      daemon: daemonOf({ running: false, pid: null, busy: null }),
      web: { ...systemView().web, servedBy: 'standby' },
    });
    await flush(3100);
    await click('Daemon', 'Start daemon');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.startDaemon).toHaveBeenCalledTimes(1);
    await flush(1000);
    expect(card('Daemon').getByRole('button', { name: 'Starting…' })).toBeTruthy();
    current = systemView({ daemon: daemonOf({ pid: 400 }) });
    await flush(1000);
    expect(card('Daemon').getByText('400')).toBeTruthy();
    expect(card('Daemon').getByRole('button', { name: 'Restart daemon' })).toBeTruthy();
    expect(card('Daemon').getByRole('button', { name: 'Stop daemon' })).toBeTruthy();
    expect(screen.getAllByText('The daemon started').length).toBeGreaterThan(0);
  });
});

describe('statistics settings', () => {
  const registry = [
    repositoryView('/work/app', { label: 'app', displayPath: '~/work/app' }),
    repositoryView('/work/lib', { label: 'lib', displayPath: '~/work/lib', color: 'teal' }),
  ];

  const showStats = (overrides: object = {}, level = 'global') => {
    const api = show(queueOf(), overrides, `#settings/${level}/system`);
    act(() => {
      stream().open();
      stream().send({ event: 'snapshot', seq: 1, runs: [], repositories: registry });
    });
    return api;
  };

  it('shows the form with collection on and no excluded projects by default', async () => {
    showStats();
    const enabled = await screen.findByTestId('setting-stats.enabled');
    expect(
      within(enabled)
        .getByRole('switch', { name: 'Collect statistics' })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(screen.queryByTestId('setting-stats.show_cost')).toBeNull();
    const exclude = screen.getByTestId('setting-stats.exclude');
    expect(exclude.textContent).toContain('default');
    expect(within(exclude).queryAllByRole('button', { name: /^Remove/ })).toHaveLength(0);
    const card = screen.getByRole('region', { name: 'Statistics' });
    expect(card.textContent).toContain('without restarting the daemon');
    expect(card.textContent).toContain('its records stay');
    expect(within(card).getByRole('link', { name: 'Open Statistics' }).getAttribute('href')).toBe(
      '#stats',
    );
  });

  it('has no statistics form on the project tab', async () => {
    showStats({}, 'project');
    await screen.findByRole('region', { name: /General|Runs|Delivery/ }).catch(() => null);
    expect(screen.queryByTestId('setting-stats.exclude')).toBeNull();
  });

  it('excludes a project of the registry by name and writes its path', async () => {
    const api = showStats();
    const exclude = await screen.findByTestId('setting-stats.exclude');
    fireEvent.click(within(exclude).getByRole('combobox', { name: 'Excluded projects' }));
    fireEvent.click(await screen.findByRole('option', { name: 'lib' }));
    expect((await within(exclude).findByText('lib')).getAttribute('title')).toBe('~/work/lib');
    expect(exclude.querySelector('[data-project-color="teal"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.writeSettings).toHaveBeenCalledWith(
        { 'stats.exclude': ['/work/lib'] },
        'g1',
        'global',
      ),
    );
  });

  it('marks a path outside the registry and lets it go', async () => {
    const config = configView({
      settings: settingsOf({ 'stats.exclude': { path: 'stats.exclude', value: ['/old/app'] } }),
    });
    showStats({ config: vi.fn(async () => config) });
    const exclude = await screen.findByTestId('setting-stats.exclude');
    expect(within(exclude).getByText('/old/app')).toBeTruthy();
    expect(within(exclude).getByText('not in the registry')).toBeTruthy();
    fireEvent.click(within(exclude).getByRole('button', { name: 'Remove /old/app' }));
    expect(within(exclude).queryByText('/old/app')).toBeNull();
  });
});
