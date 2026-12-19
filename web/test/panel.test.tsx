// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  openTab,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from './render.tsx';
import i18next from 'i18next';
import { liveTopics } from '../src/shared/api/live/topics.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../src/app/App.tsx';
import { GroupScreen } from '../src/features/runs/group/GroupScreen.tsx';
import { Transcript } from '../src/features/runs/transcript/Transcript.tsx';
import { RunHeader } from '../src/features/runs/header/RunHeader.tsx';
import { RunList } from '../src/features/runs/list/RunList.tsx';
import { EMPTY_FILTERS } from '../src/features/runs/list/runFilter.ts';
import { files } from '../src/shared/lib/format.ts';
import { sortRuns } from '../src/shared/api/runs/runsState.ts';
import { useRuns } from '../src/shared/api/runs/useRuns.ts';

import {
  attachLive,
  FakeSocket,
  fakeApi,
  groupRow,
  groupView,
  openFake,
  repositoryView,
  runView,
  systemRow,
  topologyOf,
} from './fixtures.ts';

beforeEach(() => {
  window.localStorage.removeItem('aip.web.dismissedNotices');
  window.location.hash = '';
});

afterEach(() => {
  cleanup();
  liveTopics.detach();
  FakeSocket.answers = true;
  vi.useRealTimers();
});

type ListProps = Partial<Omit<Parameters<typeof RunList>[0], 'runs'>>;

/** The list with its search and filter at rest. */
function list(runs: Parameters<typeof RunList>[0]['runs'], props: ListProps = {}) {
  const base = {
    selectedRun: null,
    selectedGroup: null,
    now: 0,
    query: '',
    onQuery: () => undefined,
    filters: EMPTY_FILTERS,
    onFilters: () => undefined,
    onSelect: () => undefined,
    scope: 'repository' as const,
    repository: null,
  };
  return <RunList runs={runs} {...base} {...props} />;
}

function stream(): FakeSocket {
  const source = FakeSocket.last;
  if (!source) throw new Error('no event source');
  return source;
}

function attempt(seq: number, overrides: Record<string, unknown> = {}) {
  return {
    ...groupView().attempts[0]!,
    seq,
    stepId: ['plan', 'code', 'review'][seq - 1] ?? 'qa',
    stepName: ['Planner', 'Coder', 'Reviewer'][seq - 1] ?? 'qa',
    status: 'finished',
    verdict: 'done',
    ...overrides,
  };
}

describe('top bar and connection', () => {
  it('shows the aip web header and live, reconnecting and polling states', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = fakeApi();
    render(<App api={api} openStream={openFake} />);
    expect(screen.getByRole('link', { name: /aip\s*web/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /^Runs/ }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: /^Queue/ }).getAttribute('href')).toBe('#queue');
    for (const name of ['Swarm']) expect(screen.getByRole('link', { name })).toBeTruthy();
    act(() => {
      stream().open();
      stream().send({ event: 'snapshot', seq: 1, runs: [runView()] });
    });
    expect(screen.getByRole('status', { name: 'link with the daemon: Connected' })).toBeTruthy();
    // the link indicator lives in the status strip, not in the header
    expect(
      screen
        .getByRole('status', { name: 'link with the daemon: Connected' })
        .closest('[data-testid="status-bar"]'),
    ).not.toBeNull();
    expect(
      within(document.querySelector('header')!).queryByRole('status', {
        name: /link with the daemon/,
      }),
    ).toBeNull();
    act(() => stream().fail());
    expect(screen.getByRole('status', { name: 'link with the daemon: Reconnecting' })).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4500);
    });
    expect(screen.getByRole('status', { name: 'link with the daemon: Polling' })).toBeTruthy();
    expect(api.runs).toHaveBeenCalled();
    act(() => stream().open());
    expect(screen.getByRole('status', { name: 'link with the daemon: Connected' })).toBeTruthy();
  });
});

describe('run state', () => {
  it('shows the cancelled badge in the list and in the header', () => {
    const cancelled = runView({
      id: 'c',
      title: 'stopped early',
      finished: true,
      state: 'cancelled',
    });
    render(list([cancelled]));
    expect(screen.getByLabelText('Cancelled (cancelled)')).toBeTruthy();
    cleanup();
    render(<RunHeader run={cancelled} api={fakeApi()} now={0} onError={() => undefined} />);
    expect(screen.getByLabelText('Cancelled (cancelled)')).toBeTruthy();
  });
});

describe('run times', () => {
  it('counts an active run up to now and a finished one up to its end', () => {
    const now = new Date(2026, 9, 31, 15, 0).getTime();
    const started = new Date(2026, 9, 31, 14, 30).getTime();
    render(
      list(
        [
          runView({ id: 'a', title: 'active one', createdAt: started }),
          runView({
            id: 'b',
            title: 'complete one',
            createdAt: started,
            finished: true,
            state: 'finished',
            finishedAt: started + 225_000,
          }),
        ],
        { now },
      ),
    );
    expect(screen.getByText('30m00s')).toBeTruthy();
    expect(screen.getByText('3m45s')).toBeTruthy();
  });
});

describe('needs_human runs', () => {
  const waiting = () =>
    runView({ id: 'w', title: 'waiting one', state: 'needs_human', waiting: 3, createdAt: 1 });

  it('sorts waiting runs first, then active, then finished, newest first', () => {
    const runs = [
      runView({ id: 'fin', finished: true, state: 'finished', createdAt: 9 }),
      runView({ id: 'new', createdAt: 8 }),
      runView({ id: 'old-wait', state: 'needs_human', waiting: 1, createdAt: 1 }),
      runView({ id: 'old', createdAt: 2 }),
    ];
    expect(sortRuns(runs).map((run) => run.id)).toEqual(['old-wait', 'new', 'old', 'fin']);
  });

  it('sorts a run returned to its queue among the finished ones by finish time', () => {
    const runs = [
      runView({ id: 'fin', finished: true, state: 'finished', createdAt: 9, finishedAt: 50 }),
      runView({ id: 'active', createdAt: 8, startedAt: 80 }),
      runView({
        id: 'queued',
        finished: true,
        state: 'queued',
        queueItem: 'q1',
        createdAt: 1,
        finishedAt: 70,
      }),
    ];
    expect(sortRuns(runs).map((run) => run.id)).toEqual(['active', 'queued', 'fin']);
  });

  it('puts frozen and paused runs below running ones and above finished ones', () => {
    const runs = [
      runView({ id: 'fin', finished: true, state: 'finished', createdAt: 9, finishedAt: 99 }),
      runView({ id: 'frozen', state: 'frozen', hold: 'frozen', createdAt: 5, startedAt: 500 }),
      runView({ id: 'paused', state: 'paused', hold: 'paused', createdAt: 6, startedAt: 1 }),
      runView({ id: 'active', createdAt: 1, startedAt: 10 }),
    ];
    expect(sortRuns(runs).map((run) => run.id)).toEqual(['active', 'paused', 'frozen', 'fin']);
  });

  it('sorts finished runs by finish time and the ones without it last, by creation time', () => {
    const runs = [
      runView({ id: 'cancelled', finished: true, state: 'cancelled', createdAt: 400 }),
      runView({ id: 'early', finished: true, state: 'finished', createdAt: 300, finishedAt: 10 }),
      runView({ id: 'late', finished: true, state: 'finished', createdAt: 1, finishedAt: 20 }),
      runView({ id: 'older', finished: true, state: 'cancelled', createdAt: 100 }),
    ];
    expect(sortRuns(runs).map((run) => run.id)).toEqual(['late', 'early', 'cancelled', 'older']);
  });

  it('sorts by start time, not by creation time', () => {
    const runs = [
      runView({ id: 'created-late', createdAt: 50, startedAt: 100 }),
      runView({ id: 'created-early', createdAt: 10, startedAt: 200 }),
    ];
    expect(sortRuns(runs).map((run) => run.id)).toEqual(['created-early', 'created-late']);
  });

  it('puts an unfinished run that is not started above started ones', () => {
    const runs = [
      runView({ id: 'started', createdAt: 10, startedAt: 500 }),
      runView({ id: 'queued', createdAt: 5, startedAt: null }),
      runView({ id: 'queued-new', createdAt: 8, startedAt: null }),
    ];
    expect(sortRuns(runs).map((run) => run.id)).toEqual(['queued-new', 'queued', 'started']);
  });

  it('shows needs_human ×N in the list and header, and active after the answer', () => {
    const { rerender } = render(list([waiting()], { now: 1000 }));
    expect(screen.getByText(/^Needs answer ×3/)).toBeTruthy();
    rerender(list([{ ...waiting(), state: 'active', waiting: 0 }], { now: 1000 }));
    expect(screen.queryByText(/Needs answer/)).toBeNull();
    expect(screen.getByText(/^Active/)).toBeTruthy();
  });

  it('shows a plain needs_human badge for a single waiting group', () => {
    const run = { ...waiting(), waiting: 1 };
    render(<RunHeader run={run} api={fakeApi()} now={0} onError={() => undefined} />);
    expect(screen.getByText('Needs answer')).toBeTruthy();
    expect(screen.getByLabelText('Needs answer (needs_human)')).toBeTruthy();
  });

  it('shows the task number in the run header', () => {
    render(
      <RunHeader
        run={{ ...waiting(), number: 12 }}
        api={fakeApi()}
        now={0}
        onError={() => undefined}
      />,
    );
    expect(screen.getByText('#12')).toBeTruthy();
  });

  it('shows needs_human ×N in the run header', () => {
    render(<RunHeader run={waiting()} api={fakeApi()} now={0} onError={() => undefined} />);
    expect(screen.getByText('Needs answer ×3')).toBeTruthy();
  });
});

describe('run tree', () => {
  it('does not mark runs created by the queue', () => {
    render(
      list(
        [
          runView({ id: 'a', title: 'queued test', fromQueue: true }),
          runView({ id: 'b', title: 'manual start', fromQueue: false }),
        ],
        { now: 61_000 },
      ),
    );
    expect(screen.queryByText('from the queue')).toBeNull();
    expect(screen.getByText('queued test')).toBeTruthy();
    expect(screen.getByText('manual start')).toBeTruthy();
  });

  it('labels runs by their tasks and lists the groups of the selected run', () => {
    render(
      list(
        [
          runView({
            id: 'a',
            title: 'add the aip version command',
            groups: [groupRow(), groupRow({ slug: 'signup', title: 'Sign-up' })],
          }),
          runView({
            id: 'b',
            title: 'build a web interface',
            liveDiff: { files: 2, added: 367, removed: 0 },
          }),
        ],
        { selectedRun: 'a', selectedGroup: 'login', now: 61_000 },
      ),
    );
    const runs = screen
      .getAllByRole('button', { expanded: true })
      .concat(screen.getAllByRole('button', { expanded: false }));
    expect(within(runs[0]!).getByText('add the aip version command')).toBeTruthy();
    expect(within(runs[0]!).getByText('feature')).toBeTruthy();
    expect(within(runs[1]!).getByText('2 files +367 −0')).toBeTruthy();
    const groups = screen.getAllByRole('list', { name: 'run groups' });
    expect(groups).toHaveLength(1);
    expect(within(groups[0]!).getByText('Sign-in')).toBeTruthy();
    expect(within(groups[0]!).getByText('Sign-up')).toBeTruthy();
  });

  function renderSelected(run: ReturnType<typeof runView>) {
    render(list([run], { selectedRun: run.id, now: 61_000 }));
  }

  it('shows no group list for a run with a single group', () => {
    renderSelected(runView());
    expect(screen.queryByRole('list', { name: 'run groups' })).toBeNull();
    expect(screen.queryByText('Sign-in')).toBeNull();
  });

  it('shows no group list while the task is still being split', () => {
    renderSelected(
      runView({ groups: [], split: { status: 'running', reason: null, question: null } as never }),
    );
    expect(screen.queryByRole('list', { name: 'run groups' })).toBeNull();
  });
});

describe('run page', () => {
  it('opens the only group on the right without a group list', async () => {
    const api = fakeApi({ group: vi.fn(async () => groupView()) });
    render(<App api={api} openStream={openFake} />);
    act(() => stream().send({ event: 'snapshot', seq: 1, runs: [runView()] }));
    expect(await screen.findByRole('region', { name: 'group Sign-in' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'run groups' })).toBeNull();
  });

  it('opens the only group by its address', async () => {
    window.location.hash = '#runs/run1/login';
    const api = fakeApi({ group: vi.fn(async () => groupView()) });
    render(<App api={api} openStream={openFake} />);
    act(() => stream().send({ event: 'snapshot', seq: 1, runs: [runView()] }));
    expect(await screen.findByRole('region', { name: 'group Sign-in' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'run groups' })).toBeNull();
  });

  it('opens the group that needs attention, switches groups and keeps a typed answer', async () => {
    const api = fakeApi({
      group: vi.fn(async (_run: string, slug: string) =>
        groupView({ slug, title: slug === 'signup' ? 'Sign-up' : 'Sign-in' }),
      ),
    });
    const asking = groupRow({
      slug: 'signup',
      title: 'Sign-up',
      status: 'needs_human',
      question: 'OAuth?',
    });
    const run = runView({
      groups: [groupRow({ status: 'merged', diff: { files: 2, added: 3, removed: 1 } }), asking],
    });
    render(<App api={api} openStream={openFake} />);
    act(() =>
      stream().send({ event: 'snapshot', seq: 1, runs: [run], repositories: [repositoryView()] }),
    );
    const tree = screen.getByRole('list', { name: 'run groups' });
    expect(within(tree).getAllByRole('button')[0]?.textContent).toContain('Sign-up');
    expect(screen.getByRole('region', { name: 'group Sign-up' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('answer for Sign-up'), {
      target: { value: 'password' },
    });
    act(() =>
      stream().send({
        event: 'run',
        seq: 2,
        run: { ...run, usage: { inputTokens: 5000, outputTokens: 1 } },
      }),
    );
    expect((screen.getByLabelText('answer for Sign-up') as HTMLTextAreaElement).value).toBe(
      'password',
    );
    fireEvent.click(within(tree).getByText('Sign-in'));
    const login = screen.getByRole('region', { name: 'group Sign-in' });
    expect(login.querySelector('header')!.textContent).not.toContain('2 files');
    expect(
      within(screen.getByRole('complementary', { name: 'Run summary' })).getByLabelText(
        'Merged (merged)',
      ).className,
    ).toContain('bg-status-ok-bg');
    expect(window.location.hash).toBe('#runs/run1/login');
    fireEvent.click(within(tree).getByText('Sign-up'));
    expect((screen.getByLabelText('answer for Sign-up') as HTMLTextAreaElement).value).toBe(
      'password',
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Answer' }));
    await waitFor(() => expect(api.answer).toHaveBeenCalledWith('run1', 'signup', 'password'));
  });

  it('delivers, and asks before delivering with --force', async () => {
    const api = fakeApi();
    const run = runView({
      finished: true,
      delivery: { applied: 0, merged: 1, failed: 1, inProgress: false, finishedAt: null },
      groups: [groupRow({ status: 'merged', delivery: 'apply_failed' })],
    });
    api.group = vi.fn(async () =>
      groupView({
        status: 'merged',
        delivery: {
          state: 'apply_failed',
          reason: 'the changes conflict with your working tree',
          files: ['src/app.ts'],
          conflicts: [],
          userEdits: [],
          manual: false,
          finishedAt: null,
        },
      }),
    );
    render(<App api={api} openStream={openFake} />);
    act(() =>
      stream().send({ event: 'snapshot', seq: 1, runs: [run], repositories: [repositoryView()] }),
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'More' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Deliver with --force…' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('src/app.ts');
    expect(within(dialog).getByText('the changes conflict with your working tree')).toBeTruthy();
    fireEvent.click(within(dialog).getByText('Deliver with --force'));
    await waitFor(() => expect(api.apply).toHaveBeenCalledWith('run1', true));
    fireEvent.click(screen.getByRole('button', { name: 'Deliver' }));
    await waitFor(() => expect(api.apply).toHaveBeenCalledWith('run1', false));
  });
});

describe('marking a run delivered by hand', () => {
  const failedRun = () =>
    runView({
      finished: true,
      delivery: { applied: 0, merged: 1, failed: 1, inProgress: false, finishedAt: null },
      groups: [groupRow({ status: 'merged', delivery: 'apply_failed' })],
    });
  const open = async (api: ReturnType<typeof fakeApi>, run = failedRun()) => {
    render(<App api={api} openStream={openFake} />);
    act(() =>
      stream().send({ event: 'snapshot', seq: 1, runs: [run], repositories: [repositoryView()] }),
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'More' }), { key: 'Enter' });
    return screen.findByRole('menuitem', { name: 'Mark as delivered…' });
  };

  it('asks first and then marks the run', async () => {
    const api = fakeApi();
    fireEvent.click(await open(api));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark as delivered' }));
    await waitFor(() => expect(api.markDelivered).toHaveBeenCalledWith('run1'));
  });

  it('does nothing when the question is declined', async () => {
    const api = fakeApi();
    fireEvent.click(await open(api));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Do not mark' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.markDelivered).not.toHaveBeenCalled();
  });

  it('is not available when nothing waits for delivery', async () => {
    const api = fakeApi();
    const item = await open(
      api,
      runView({
        finished: true,
        delivery: { applied: 1, merged: 1, failed: 0, inProgress: false, finishedAt: 1 },
        groups: [groupRow({ status: 'merged', delivery: 'applied' })],
      }),
    );
    expect(item.getAttribute('aria-disabled')).toBe('true');
  });
});

function panel(
  api: ReturnType<typeof fakeApi>,
  onlyReplies = false,
  onOnlyReplies?: (value: boolean) => void,
  row: ReturnType<typeof groupRow> = groupRow(),
) {
  return render(
    <GroupScreen
      api={api}
      runId="run1"
      row={row}
      draftKey="run1/login"
      drafts={{}}
      onDraft={() => undefined}
      onClearDrafts={() => undefined}
      onError={() => undefined}
      onlyReplies={onlyReplies}
      {...(onOnlyReplies ? { onOnlyReplies } : {})}
    />,
  );
}

describe('attempts and transcript', () => {
  it('opens only the last of several attempts and the others on click', async () => {
    const api = fakeApi({
      group: vi.fn(async () =>
        groupView({
          attempts: [attempt(1), attempt(2), attempt(3, { status: 'running', verdict: null })],
        }),
      ),
    });
    panel(api);
    await screen.findByText('#3 Reviewer');
    const heads = () => screen.getAllByRole('button', { name: /^attempt \d+/ });
    expect(heads().map((head) => head.getAttribute('aria-expanded'))).toEqual([
      'false',
      'false',
      'true',
    ]);
    await waitFor(() => expect(api.transcript).toHaveBeenCalledWith('run1', 'login', 3, 0));
    expect(api.transcript).toHaveBeenCalledTimes(1);
    fireEvent.click(heads()[0]!);
    await waitFor(() => expect(api.transcript).toHaveBeenCalledWith('run1', 'login', 1, 0));
  });

  it('takes the group and the log from the connection, without requests, and drops a folded log', async () => {
    FakeSocket.answers = false;
    const api = fakeApi();
    const socket = attachLive();
    panel(api);
    const running = attempt(1, { status: 'running', verdict: null });
    act(() => socket.topic('group', groupView({ attempts: [running] })));
    await screen.findByRole('button', { name: /^attempt 1/ });
    const part = (cursor: number, isRunning: boolean, text: string) => ({
      runId: 'run1',
      group: 'login',
      seq: 1,
      cursor,
      running: isRunning,
      entries: [{ kind: 'text', text }],
    });
    act(() => socket.topic('transcript', part(2, true, 'first entry')));
    act(() => socket.topic('transcript', part(3, true, 'second entry')));
    expect(screen.getByText('first entry')).toBeTruthy();
    expect(screen.getByText('second entry')).toBeTruthy();
    // the run changed: the server sends the group again
    const second = attempt(2, { status: 'running', verdict: null });
    act(() => socket.topic('group', groupView({ attempts: [attempt(1), second] })));
    await screen.findByRole('button', { name: /^attempt 2/ });
    expect(api.group).not.toHaveBeenCalled();
    expect(api.transcript).not.toHaveBeenCalled();
    // a folded attempt holds no subscription
    const held = () => socket.subscriptions('transcript').map((message) => message.topic?.seq);
    expect(held()).toEqual([1, 2]);
    fireEvent.click(screen.getByRole('button', { name: /^attempt 1/ }));
    expect(held()).toEqual([2]);
    fireEvent.click(screen.getByRole('button', { name: /^attempt 1/ }));
    expect(socket.subscriptions('transcript').at(-1)?.topic).toMatchObject({ seq: 1, after: 3 });
  });

  it('shows refused commands with patterns and a hint for the group', async () => {
    const command = `cd /very/long/worktree/path/${'x'.repeat(200)} && claude plugin test integrations/claude-code`;
    const api = fakeApi({
      group: vi.fn(async () =>
        groupView({
          status: 'needs_human',
          question: 'run claude plugin test',
          permissionHints: ['claude plugin *'],
          attempts: [
            attempt(1, {
              status: 'finished',
              verdict: 'needs_human',
              denials: [
                {
                  tool: 'Bash',
                  command,
                  suggestions: [
                    {
                      part: 'claude plugin test integrations/claude-code',
                      pattern: 'claude plugin *',
                    },
                  ],
                },
                {
                  tool: 'Bash',
                  command: "cat > /tmp/x <<'EOF'",
                  suggestions: [{ part: "cat > /tmp/x <<'EOF'", pattern: null }],
                },
              ],
            }),
          ],
        }),
      ),
    });
    panel(api);
    expect(await screen.findByText('denials: 2')).toBeTruthy();
    const denials = screen.getByRole('region', { name: 'permission denials' });
    expect(within(denials).getByText(`Bash ${command}`).tagName).toBe('CODE');
    expect(within(denials).getByText('claude plugin *')).toBeTruthy();
    expect(within(denials).getByText('no pattern can allow this command')).toBeTruthy();
    const hint = screen.getByRole('region', { name: 'permissions hint' });
    expect(hint.textContent).toContain('Add to allow_commands: claude plugin *');
    expect(hint.textContent).toContain(
      'A retry or an answer to the question picks up the new permissions',
    );
  });

  it('shows a group from a daemon that does not send refused commands', async () => {
    const legacy = groupView() as Partial<ReturnType<typeof groupView>>;
    delete legacy.permissionHints;
    for (const item of legacy.attempts ?? []) delete (item as Partial<typeof item>).denials;
    panel(fakeApi({ group: vi.fn(async () => legacy as ReturnType<typeof groupView>) }));
    expect(await screen.findByText('#1 Coder')).toBeTruthy();
    expect(screen.queryByText(/denials:/)).toBeNull();
  });

  it('shows the model, not the specialist slug, in the title of an attempt', async () => {
    panel(fakeApi());
    await screen.findByText('#1 Coder');
    expect(screen.getByText('sonnet').getAttribute('title')).toBe('coder · claude sonnet');
    expect(screen.queryByText('coder')).toBeNull();
  });

  it('shows no refused commands for a group without them', async () => {
    panel(fakeApi());
    await screen.findByText('#1 Coder');
    expect(screen.queryByText(/denials:/)).toBeNull();
    expect(screen.queryByRole('region', { name: 'permissions hint' })).toBeNull();
  });

  it('shows the specialist text as marked markdown, folds tool results under calls and errors in red', async () => {
    const api = fakeApi({
      group: vi.fn(async () =>
        groupView({
          attempts: [attempt(1, { summary: 'summary of the step' })],
          diff: {
            files: [
              { path: 'README.md', added: 1, removed: 0 },
              { path: 'logo.png', added: null, removed: null },
            ],
            added: 1,
            removed: 0,
            revision: 'r1',
          },
        }),
      ),
      transcript: vi.fn(async () => ({
        runId: 'run1',
        group: 'login',
        seq: 1,
        cursor: 6,
        running: false,
        entries: [
          { kind: 'text' as const, text: '## Plan outline\n\n- item\n\n<script>alert(1)</script>' },
          {
            kind: 'tool_call' as const,
            id: 't1',
            name: 'Edit',
            summary: 'src/app.ts',
            input: '{}',
          },
          { kind: 'tool_result' as const, id: 't1', text: 'updated', error: false },
          { kind: 'tool_call' as const, id: 't2', name: 'Bash', summary: 'npm test', input: '{}' },
          {
            kind: 'tool_result' as const,
            id: 't2',
            text: 'permission denied: needs approval',
            error: true,
          },
          {
            kind: 'result' as const,
            text: null,
            error: false,
            verdict: 'done',
            inputTokens: 1500,
            outputTokens: 20,
          },
        ],
      })),
    });
    panel(api);
    const message = await screen.findByRole('region', { name: 'specialist text' });
    expect(within(message).getByText('Specialist')).toBeTruthy();
    expect(within(message).getByRole('heading', { name: 'Plan outline' })).toBeTruthy();
    expect(document.querySelector('script')).toBeNull();
    expect(screen.getByText('<script>alert(1)</script>')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'attempt summary' }).textContent).toContain(
      'summary of the step',
    );
    expect(screen.getByText('src/app.ts')).toBeTruthy();
    const ok = screen.getByRole('button', { name: /result · updated/ });
    expect(ok.getAttribute('aria-expanded')).toBe('false');
    const error = screen.getByRole('button', { name: /Error permission denied/ });
    expect(error.closest('div.border-status-err\\/30, [class*="bg-status-err-bg"]')).toBeTruthy();
    fireEvent.click(error);
    expect(error.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/1\.5k in/)).toBeTruthy();
    expect(screen.queryByText('{"type":"system"}')).toBeNull();
    fireEvent.click(screen.getByLabelText(/raw log/));
    expect(screen.getByText('{"type":"system"}')).toBeTruthy();
    openTab(/^Changes/);
    expect(screen.getByText('README.md')).toBeTruthy();
    expect(screen.getByText('binary')).toBeTruthy();
  });

  it('keeps reading the transcript of a running attempt from its cursor', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const transcript = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run1',
        group: 'login',
        seq: 1,
        cursor: 2,
        running: true,
        entries: [{ kind: 'text', text: 'first entry' }],
      })
      .mockResolvedValue({
        runId: 'run1',
        group: 'login',
        seq: 1,
        cursor: 5,
        running: false,
        entries: [{ kind: 'text', text: 'second entry' }],
      });
    const socket = attachLive();
    panel(fakeApi({ transcript }));
    expect(await screen.findByText('first entry')).toBeTruthy();
    expect(socket.subscriptions('transcript')[0]?.topic).toMatchObject({ seq: 1, after: 0 });
    // no request on a timer: the next part comes when the server sends it
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(transcript).toHaveBeenCalledTimes(1);
    // the connection breaks and comes back: the log goes on from the cursor
    let next: FakeSocket | null = null;
    act(() => {
      liveTopics.down();
      next = attachLive();
    });
    expect(next!.subscriptions('transcript')[0]?.topic).toMatchObject({ seq: 1, after: 2 });
    expect(await screen.findByText('second entry')).toBeTruthy();
    expect(screen.getByText('first entry')).toBeTruthy();
    expect(transcript).toHaveBeenLastCalledWith('run1', 'login', 1, 2);
  });

  function logApi(extra: Record<string, unknown> = {}) {
    return fakeApi({
      group: vi.fn(async () =>
        groupView({
          attempts: [
            attempt(1, { summary: 'summary of the step', feedback: 'a remark', ...extra }),
          ],
        }),
      ),
      transcript: vi.fn(async () => ({
        runId: 'run1',
        group: 'login',
        seq: 1,
        cursor: 4,
        running: false,
        entries: [
          { kind: 'text' as const, text: 'specialist answer' },
          { kind: 'tool_call' as const, id: 't1', name: 'Read', summary: 'a.ts', input: '{}' },
          { kind: 'tool_result' as const, id: 't1', text: 'ok', error: false },
          {
            kind: 'tool_call' as const,
            id: 't2',
            name: 'mcp__aip__swarm_report',
            summary: 'done',
            input: '{}',
          },
        ],
      })),
    });
  }

  it('lists the files changed outside the worktree in a block and counts them in the head', async () => {
    const list = Array.from({ length: 10 }, (_, index) => `docs/file-${index}.md`);
    panel(logApi({ outsideChanges: list }));
    const head = await screen.findByRole('button', {
      name: '10 files in the working copy changed during step Planner (#1)',
    });
    expect(head.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(head);
    expect(head.getAttribute('aria-expanded')).toBe('true');
    const block = head.parentElement!.parentElement!;
    const chips = [...block.querySelectorAll('li code')];
    expect(chips.map((item) => item.textContent)).toEqual(list);
    chips.forEach((chip, index) => {
      expect(chip.className).toContain('bg-muted');
      expect(chip.className).toContain('break-all');
      expect(chip.getAttribute('title')).toBe(list[index]);
    });
    expect(screen.getByText(/may have changed them/)).toBeTruthy();
    expect(screen.getByText('in working copy: 10')).toBeTruthy();
  });

  it('keeps a short list of outside changes open and shows nothing without them', async () => {
    panel(logApi({ outsideChanges: ['README.md'] }));
    const head = await screen.findByRole('button', {
      name: /1 file in the working copy changed during step/,
    });
    expect(head.getAttribute('aria-expanded')).toBe('true');
    cleanup();
    panel(fakeApi());
    await screen.findByText('#1 Coder');
    expect(
      screen.queryByRole('button', { name: /in the working copy changed during step/ }),
    ).toBeNull();
    expect(screen.queryByText(/in working copy:/)).toBeNull();
  });

  describe('one notice of a group', () => {
    const crowded = (extra: Record<string, unknown> = {}, row = groupRow()) =>
      render(
        <GroupScreen
          api={fakeApi({
            group: vi.fn(async () =>
              groupView({
                warnings: ['config refreshed: no changes', 'permissions not refreshed: boom'],
                attempts: [attempt(1, { outsideChanges: ['a.md'] })],
                ...extra,
              }),
            ),
          })}
          runId="run1"
          row={row}
          draftKey="run1/login"
          drafts={{}}
          onDraft={() => undefined}
          onClearDrafts={() => undefined}
          onError={() => undefined}
        />,
      );

    it('shows only the reason of a failure', async () => {
      crowded({}, groupRow({ status: 'failed', reason: 'boom' }));
      await screen.findByText('#1 Planner');
      expect(screen.getByText('boom')).toBeTruthy();
      expect(screen.queryByText(/config refreshed/)).toBeNull();
      expect(screen.queryByText(/permissions not refreshed/)).toBeNull();
      expect(screen.queryByRole('button', { name: /in the working copy changed/ })).toBeNull();
    });

    it('shows the second of two warnings and keeps it closed after a new mount', async () => {
      const first = crowded({ attempts: [attempt(1)] });
      expect(await screen.findByText('permissions not refreshed: boom')).toBeTruthy();
      expect(screen.queryByText('config refreshed: no changes')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss notice' }));
      expect(screen.queryByText('permissions not refreshed: boom')).toBeNull();
      first.unmount();
      crowded({ attempts: [attempt(1)] });
      await screen.findByText('#1 Planner');
      expect(screen.queryByText('permissions not refreshed: boom')).toBeNull();
      expect(screen.queryByText('config refreshed: no changes')).toBeNull();
    });

    it('closes the outside changes block without folding it and keeps the count', async () => {
      crowded({ warnings: [] });
      const head = await screen.findByRole('button', { name: /in the working copy changed/ });
      expect(head.getAttribute('aria-expanded')).toBe('true');
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss notice' }));
      expect(screen.queryByRole('button', { name: /in the working copy changed/ })).toBeNull();
      expect(screen.getByText('in working copy: 1')).toBeTruthy();
    });

    it('shows a new hint after the warning was closed', async () => {
      const first = crowded({ attempts: [attempt(1)] });
      await screen.findByText('permissions not refreshed: boom');
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss notice' }));
      first.unmount();
      crowded({ attempts: [attempt(1)], permissionHints: ['claude plugin *'] });
      const hint = await screen.findByRole('region', { name: 'permissions hint' });
      expect(hint.textContent).toContain('claude plugin *');
      expect(within(hint).getByRole('button', { name: 'Dismiss notice' })).toBeTruthy();
    });

    it('keeps the delivery failure next to the notice', async () => {
      crowded(
        {
          attempts: [attempt(1)],
          delivery: {
            state: 'apply_failed',
            reason: 'conflict',
            files: [],
            conflicts: [],
            userEdits: [],
            manual: false,
            finishedAt: null,
          },
        },
        groupRow({ status: 'merged', delivery: 'apply_failed' }),
      );
      expect(await screen.findByText('permissions not refreshed: boom')).toBeTruthy();
      expect(screen.getByText('Delivery failed')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Retry delivery' })).toBeTruthy();
    });
  });

  it('keeps the attempt open when a nested block is folded', async () => {
    panel(logApi());
    await screen.findByText('specialist answer');
    const attemptHead = screen.getByRole('button', { name: /^attempt 1/ });
    const nested = screen.getByText('mcp__aip__swarm_report').closest('button')!;
    fireEvent.click(nested);
    expect(nested.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(nested);
    expect(nested.getAttribute('aria-expanded')).toBe('false');
    expect(attemptHead.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('specialist answer')).toBeTruthy();
  });

  it('puts the summary and the feedback under the log', async () => {
    panel(logApi());
    await screen.findByText('specialist answer');
    const heading = screen.getByRole('heading', { name: 'Log' });
    const summary = screen.getByRole('region', { name: 'attempt summary' });
    const feedback = screen.getByRole('region', { name: 'feedback' });
    const after = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(heading.compareDocumentPosition(summary) & after).toBeTruthy();
    expect(heading.compareDocumentPosition(feedback) & after).toBeTruthy();
    expect(screen.getByText('Read').compareDocumentPosition(summary) & after).toBeTruthy();
  });

  it('shows the whole log without a scroll area of its own', async () => {
    panel(logApi());
    await screen.findByText('specialist answer');
    expect(
      document.querySelector('[class*="overflow-y"]:has(ol[aria-label="attempts"])'),
    ).toBeNull();
    expect(screen.getByText('mcp__aip__swarm_report')).toBeTruthy();
  });

  it('shows only the specialist answers when the run asks for it, with no switch of its own', async () => {
    const { rerender } = panel(logApi(), true);
    await screen.findByText('specialist answer');
    expect(screen.queryByText('Read')).toBeNull();
    expect(screen.queryByLabelText('Specialist replies')).toBeNull();
    rerender(
      <GroupScreen
        api={logApi()}
        runId="run1"
        row={groupRow()}
        draftKey="run1/login"
        drafts={{}}
        onDraft={() => undefined}
        onClearDrafts={() => undefined}
        onError={() => undefined}
        onlyReplies={false}
      />,
    );
    expect(await screen.findByText('Read')).toBeTruthy();
  });

  it('has the switch of the filter in the group header', async () => {
    const onOnlyReplies = vi.fn();
    panel(logApi(), false, onOnlyReplies);
    await screen.findByText('specialist answer');
    fireEvent.click(screen.getByRole('switch', { name: 'Specialist replies' }));
    expect(onOnlyReplies).toHaveBeenCalledWith(true);
  });

  describe('watch button', () => {
    const scrollTo = vi.fn();
    beforeEach(() => {
      scrollTo.mockClear();
      Object.defineProperty(Element.prototype, 'scrollTo', {
        configurable: true,
        value: scrollTo,
      });
      vi.stubGlobal('matchMedia', () => ({ matches: false }));
    });
    afterEach(() => {
      Reflect.deleteProperty(Element.prototype, 'scrollTo');
      vi.unstubAllGlobals();
    });

    it('stands before the switch, hides after a click and returns after scrolling up', async () => {
      panel(logApi(), false, vi.fn());
      await screen.findByText('specialist answer');
      const watch = screen.getByRole('button', { name: 'Watch' });
      const toggle = screen.getByRole('switch', { name: 'Specialist replies' });
      expect(watch.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fireEvent.click(watch);
      expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }));
      expect(screen.queryByRole('button', { name: 'Watch' })).toBeNull();
      fireEvent.wheel(window, { deltaY: -40 });
      expect(await screen.findByRole('button', { name: 'Watch' })).toBeTruthy();
    });

    it.each(['merged', 'failed', 'cancelled'] as const)(
      'is absent for a group with status %s',
      async (status) => {
        panel(logApi(), false, vi.fn(), groupRow({ status }));
        await screen.findByText('specialist answer');
        expect(screen.queryByRole('button', { name: 'Watch' })).toBeNull();
      },
    );

    it('is absent on other tabs and turns the mode off when leaving the log', async () => {
      panel(logApi());
      await screen.findByText('specialist answer');
      fireEvent.click(screen.getByRole('button', { name: 'Watch' }));
      await screen.findByRole('tab', { name: 'Changes' });
      openTab('Changes');
      expect(screen.queryByRole('button', { name: 'Watch' })).toBeNull();
      openTab('Log');
      expect(await screen.findByRole('button', { name: 'Watch' })).toBeTruthy();
    });
  });

  it('has no switch of JSON', async () => {
    panel(logApi());
    await screen.findByText('specialist answer');
    expect(screen.queryByRole('switch', { name: /JSON/ })).toBeNull();
  });

  it('says so when there are no specialist answers yet', async () => {
    const api = logApi();
    api.transcript = vi.fn(async () => ({
      runId: 'run1',
      group: 'login',
      seq: 1,
      cursor: 1,
      running: false,
      entries: [{ kind: 'tool_call' as const, id: 't1', name: 'Read', summary: 'a', input: '{}' }],
    }));
    panel(api, true);
    expect(await screen.findByText('No specialist replies yet.')).toBeTruthy();
  });
});

describe('plural of files', () => {
  it('declines the word by the count', async () => {
    const count = (list: number[]) => list.map((value) => files(value, i18next.t));
    expect(count([1, 3])).toEqual(['1 file', '3 files']);
    await i18next.changeLanguage('ru');
    expect(count([1, 2, 5, 11, 21, 22])).toEqual([
      '1 файл',
      '2 файла',
      '5 файлов',
      '11 файлов',
      '21 файл',
      '22 файла',
    ]);
  });
});

describe('run names', () => {
  it('shows the title and the name, and keeps the run id out of sight but in the link', () => {
    render(<App api={fakeApi()} openStream={openFake} />);
    act(() =>
      stream().send({
        event: 'snapshot',
        seq: 1,
        runs: [runView({ id: 'mvwed8krym92', title: 'add a flag', name: null })],
        repositories: [repositoryView()],
      }),
    );
    expect(screen.getAllByText('add a flag').length).toBeGreaterThan(0);
    act(() =>
      stream().send({
        event: 'run',
        seq: 2,
        run: runView({
          id: 'mvwed8krym92',
          title: 'Flag --json for version',
          name: 'add-version-json-flag',
        }),
      }),
    );
    // the third occurrence is the hidden run title in the group header
    const visible = screen
      .getAllByText('Flag --json for version')
      .filter((element) => !element.closest('[aria-hidden="true"]'));
    expect(visible).toHaveLength(2);
    expect(screen.getAllByText('add-version-json-flag')).toHaveLength(2);
    expect(screen.queryByText('mvwed8krym92')).toBeNull();
    expect(document.body.innerHTML).toContain('mvwed8krym92');
    expect(window.location.hash).toBe('#runs/mvwed8krym92');
  });
});

describe('daemon build', () => {
  const panel = { version: '0.1.0', fingerprint: 'new', builtAt: 2 };

  it('shows how to restart an older daemon and hides the warning once it matches', () => {
    render(<App api={fakeApi()} openStream={openFake} />);
    act(() =>
      stream().send({
        event: 'snapshot',
        seq: 1,
        runs: [],
        daemon: {
          outdated: 'daemon',
          pid: 1825,
          daemon: { version: '0.1.0', fingerprint: 'old', builtAt: 1 },
          client: panel,
          busy: true,
        },
      }),
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('older build than this panel');
    expect(alert.textContent).toContain('kill 1825');
    expect(alert.textContent).toContain('daemon: 0.1.0 old · panel: 0.1.0 new');
    act(() => stream().send({ event: 'daemon', daemon: null }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('asks to restart aip web when the daemon is newer', () => {
    render(<App api={fakeApi()} openStream={openFake} />);
    act(() =>
      stream().send({
        event: 'daemon',
        daemon: {
          outdated: 'client',
          pid: 1825,
          daemon: { version: '0.2.0', fingerprint: 'newer', builtAt: 3 },
          client: panel,
          busy: false,
        },
      }),
    );
    expect(screen.getByRole('alert').textContent).toContain('restart aip web');
    expect(screen.getByRole('alert').textContent).not.toContain('kill');
  });
});

describe('useRuns stability', () => {
  it('keeps the same array without events and on a repeated event, and old objects on a change', () => {
    const { result, rerender } = renderHook(() => useRuns(fakeApi(), openFake));
    const source = FakeSocket.last!;
    const a = runView({ id: 'a' });
    const b = runView({ id: 'b' });
    act(() => source.send({ event: 'snapshot', seq: 1, runs: [a, b] }));
    const first = result.current.runs;
    rerender();
    expect(result.current.runs).toBe(first);
    act(() => source.send({ event: 'run', seq: 2, run: a }));
    expect(result.current.runs).toBe(first);
    act(() => source.send({ event: 'run', seq: 3, run: { ...a, title: 'Something else' } }));
    expect(result.current.runs).not.toBe(first);
    expect(result.current.runs.find((run) => run.id === 'b')).toBe(
      first.find((run) => run.id === 'b'),
    );
    const second = result.current.runs;
    act(() =>
      source.send({ event: 'snapshot', seq: 4, runs: [{ ...a, title: 'Something else' }, b] }),
    );
    expect(result.current.runs).toBe(second);
  });
});

describe('tag catalog and filter', () => {
  const auth = { id: 'ta', repository: '/repo', name: 'auth', color: 'red' as const, task: null };

  it('keeps the catalog from the snapshot and updates it on the tags event', () => {
    const api = fakeApi();
    const { result } = renderHook(() => useRuns(api, openFake));
    act(() => stream().send({ event: 'snapshot', seq: 1, runs: [], tags: [auth] }));
    expect(result.current.tags).toEqual([auth]);
    act(() => stream().send({ event: 'tags', seq: 2, tags: [{ ...auth, name: 'login' }] }));
    expect(result.current.tags.map((tag) => tag.name)).toEqual(['login']);
  });

  it('keeps the tag filter after a reload, under the new name', async () => {
    window.localStorage.setItem('aip.web.runTags', JSON.stringify(['ta', 'removed']));
    const tagged = runView({ id: 'a', title: 'With a tag', tags: [auth] });
    const plain = runView({ id: 'b', title: 'Without a tag' });
    render(
      <App api={fakeApi({ runs: vi.fn(async () => [tagged, plain]) })} openStream={openFake} />,
    );
    act(() => {
      stream().open();
      stream().send({
        event: 'snapshot',
        seq: 1,
        runs: [tagged, plain],
        tags: [{ ...auth, name: 'login' }],
      });
    });
    const list = await screen.findByRole('list');
    expect(within(list).getByText('With a tag')).toBeTruthy();
    expect(within(list).queryByText('Without a tag')).toBeNull();
    expect(within(list).getByText('login')).toBeTruthy();
    // the removed tag drops out; the chosen one is a chip under the label
    expect(screen.getByRole('button', { name: 'Remove login' })).toBeTruthy();
  });

  it('ignores the status filter of the old versions and keeps the filters after a reload', async () => {
    window.localStorage.setItem('aip.web.runFilter', JSON.stringify('waiting'));
    window.localStorage.setItem(
      'aip.web.runFilters',
      JSON.stringify({
        states: ['finished'],
        pipelines: [],
        specialists: [],
        tagIds: [],
        repositories: [],
      }),
    );
    const done = runView({ id: 'a', title: 'Wrapped up', state: 'finished', finished: true });
    const live = runView({ id: 'b', title: 'Ongoing work' });
    render(<App api={fakeApi({ runs: vi.fn(async () => [done, live]) })} openStream={openFake} />);
    act(() => {
      stream().open();
      stream().send({ event: 'snapshot', seq: 1, runs: [done, live], tags: [] });
    });
    await waitFor(() => expect(document.querySelector('li[data-run="a"]')).toBeTruthy());
    expect(document.querySelector('li[data-run="b"]')).toBeNull();
  });

  it('shows nothing found with a reset that clears the tags', async () => {
    window.localStorage.setItem('aip.web.runTags', JSON.stringify(['ta']));
    const plain = runView({ id: 'b', title: 'Without a tag' });
    render(<App api={fakeApi({ runs: vi.fn(async () => [plain]) })} openStream={openFake} />);
    act(() => {
      stream().open();
      stream().send({ event: 'snapshot', seq: 1, runs: [plain], tags: [auth] });
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(document.querySelector('li[data-run="b"]')).toBeTruthy());
    const stored = JSON.parse(window.localStorage.getItem('aip.web.runFilters') ?? '{}');
    expect(stored.tagIds).toEqual([]);
  });
});

describe('JSON in the transcript', () => {
  const entries = [
    {
      kind: 'tool_call' as const,
      id: 'a',
      name: 'mcp__aip__swarm_queue',
      summary: '{"repo":"/w/app"}',
      input: '{\n  "repo": "/w/app"\n}',
    },
    {
      kind: 'tool_result' as const,
      id: 'a',
      error: false,
      text: '{"status":"running","parallel":2}',
    },
    {
      kind: 'tool_call' as const,
      id: 'b',
      name: 'TodoWrite',
      summary: '{"todos":[{"content":"Spec","status":"done"}]}',
      input: '{"todos":[{"content":"Spec","status":"done"}]}',
    },
    { kind: 'tool_call' as const, id: 'c', name: 'Edit', summary: 'src/app.ts', input: '{}' },
    { kind: 'tool_call' as const, id: 'd', name: 'Bash', summary: 'npm test', input: '{}' },
    { kind: 'tool_call' as const, id: 'e', name: 'Read', summary: 'a.ts', input: '{}' },
    { kind: 'tool_result' as const, id: 'e', error: false, text: 'export const a = 1;' },
    { kind: 'raw' as const, text: '{"type":"unknown_event"}' },
    { kind: 'raw' as const, text: 'Killed: 9' },
  ];

  function expandAll() {
    for (const button of screen.getAllByRole('button')) fireEvent.click(button);
  }

  it('renders JSON as key: value when it is off', () => {
    const { container } = render(<Transcript entries={entries} showJson={false} />);
    expandAll();
    expect(screen.getAllByText('repo: /w/app').length).toBeGreaterThan(0);
    expect(screen.getByText(/result · status: running/)).toBeTruthy();
    expect(container.textContent).toContain('status: running');
    expect(container.textContent).toContain('parallel: 2');
    expect(container.textContent).not.toContain('{"');
    expect(container.textContent).not.toContain('{\n');
    expect(container.textContent).toContain('- content: Spec');
    expect(container.textContent).toContain('status: done');
    expect(screen.getByText('src/app.ts')).toBeTruthy();
    expect(screen.getByText('npm test')).toBeTruthy();
    expect(screen.getByText('Killed: 9')).toBeTruthy();
    expect(screen.queryByText('{"type":"unknown_event"}')).toBeNull();
    expect(container.textContent).toContain('export const a = 1;');
  });

  it('shows the transcript as before when JSON is on', () => {
    const { container } = render(<Transcript entries={entries} />);
    expandAll();
    expect(screen.getAllByText('{"repo":"/w/app"}').length).toBeGreaterThan(0);
    expect(screen.getByText('{"type":"unknown_event"}')).toBeTruthy();
    expect(container.textContent).toContain('{"status":"running","parallel":2}');
  });

  it('keeps the raw log as it is', async () => {
    const api = fakeApi({
      group: vi.fn(async () => groupView({ log: { seq: 1, lines: ['{"type":"x"}'] } })),
    });
    panel(api);
    fireEvent.click(await screen.findByLabelText(/raw log/));
    expect(screen.getByText('{"type":"x"}')).toBeTruthy();
  });
});

describe('run steps', () => {
  const header = (api = fakeApi(), onError: (message: string) => void = () => undefined) =>
    render(<RunHeader run={runView()} api={api} now={0} onError={onError} />);

  const open = () => fireEvent.click(screen.getByRole('button', { name: /^Steps: / }));
  const box = (name: string) => screen.getByRole('checkbox', { name });

  it('places the steps button between Deliver and More, in the size of its neighbours', () => {
    header();
    const steps = screen.getByRole('button', { name: 'Steps: 3 of 3' });
    const deliver = screen.getByRole('button', { name: 'Deliver' });
    const more = screen.getByRole('button', { name: 'More' });
    expect(deliver.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(steps.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(steps.className).toBe(more.className);
  });

  it('shows the summary on the button and opens the list on click', () => {
    header();
    expect(screen.getByRole('button', { name: 'Steps: 3 of 3' })).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    open();
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    expect(box('Run step Coder (code)').getAttribute('aria-checked')).toBe('true');
  });

  const upcoming = (skipped: Record<string, boolean>) =>
    runView({
      steps: [
        {
          id: 'plan',
          specialist: 'plan',
          name: 'Planner',
          skipped: !!skipped.plan,
          state: 'upcoming',
        },
        {
          id: 'code',
          specialist: 'coder',
          name: 'Coder',
          skipped: !!skipped.code,
          state: 'upcoming',
        },
        {
          id: 'review',
          specialist: 'reviewer',
          name: 'Reviewer',
          skipped: !!skipped.review,
          state: 'upcoming',
        },
      ],
    });

  it('disables a finished step', () => {
    header();
    open();
    expect(box('Run step Planner (plan)').hasAttribute('disabled')).toBe(true);
    expect(box('Run step Coder (code)').hasAttribute('disabled')).toBe(false);
  });

  it('disables the last step that is not skipped', () => {
    const run = upcoming({ plan: true, code: true });
    render(<RunHeader run={run} api={fakeApi()} now={0} onError={() => undefined} />);
    open();
    expect(box('Run step Reviewer (review)').getAttribute('aria-checked')).toBe('true');
    expect(box('Run step Reviewer (review)').hasAttribute('disabled')).toBe(true);
    expect(box('Run step Planner (plan)').hasAttribute('disabled')).toBe(false);
    expect(box('Run step Coder (code)').hasAttribute('disabled')).toBe(false);
  });

  it('disables every box while a request is running', async () => {
    let finish: () => void = () => undefined;
    const api = fakeApi();
    api.skipStep = vi.fn(
      () => new Promise<never>((resolve) => (finish = () => resolve(undefined as never))),
    );
    header(api);
    open();
    fireEvent.click(box('Run step Reviewer (review)'));
    await waitFor(() => expect(box('Run step Coder (code)').hasAttribute('disabled')).toBe(true));
    for (const cb of screen.getAllByRole('checkbox'))
      expect(cb.hasAttribute('disabled')).toBe(true);
    finish();
    await waitFor(() => expect(box('Run step Coder (code)').hasAttribute('disabled')).toBe(false));
  });

  it('closes the list on Escape and returns focus to the button', async () => {
    header();
    open();
    fireEvent.keyDown(screen.getAllByRole('checkbox')[0]!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Steps: / }));
  });

  it('skips an upcoming step at once when its box is cleared', async () => {
    const api = fakeApi();
    header(api);
    open();
    fireEvent.click(box('Run step Reviewer (review)'));
    await waitFor(() => expect(api.skipStep).toHaveBeenCalledWith('run1', 'review', true));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
  });

  it('asks before skipping a running step and keeps it when declined', async () => {
    const api = fakeApi();
    header(api);
    open();
    fireEvent.click(box('Run step Coder (code)'));
    const dialog = await screen.findByRole('alertdialog');
    expect(api.skipStep).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByText('Do not skip'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.skipStep).not.toHaveBeenCalled();
    expect(box('Run step Coder (code)').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(box('Run step Coder (code)'));
    fireEvent.click(await within(await screen.findByRole('alertdialog')).findByText('Skip step'));
    await waitFor(() => expect(api.skipStep).toHaveBeenCalledWith('run1', 'code', true));
  });

  it('shows the error and keeps the box checked when the request fails', async () => {
    const api = fakeApi();
    api.skipStep = vi.fn(async () => {
      throw new Error('step `review` is refused');
    });
    const onError = vi.fn();
    header(api, onError);
    open();
    fireEvent.click(box('Run step Reviewer (review)'));
    await waitFor(() => expect(onError).toHaveBeenCalledWith('step `review` is refused'));
    expect(box('Run step Reviewer (review)').getAttribute('aria-checked')).toBe('true');
  });

  it('does not repeat the id of a step whose name already carries it', () => {
    const run = runView({
      steps: [
        {
          id: 'review',
          specialist: 'reviewer',
          name: 'Reviewer (review)',
          skipped: false,
          state: 'upcoming',
        },
        {
          id: 'review-2',
          specialist: 'reviewer',
          name: 'Reviewer (review-2)',
          skipped: false,
          state: 'upcoming',
        },
      ],
    });
    render(<RunHeader run={run} api={fakeApi()} now={0} onError={() => undefined} />);
    open();
    expect(box('Run step Reviewer (review-2)').getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByText('review-2', { selector: 'code' })).toBeNull();
  });

  it('brings a skipped step back', async () => {
    const api = fakeApi();
    const run = runView({
      steps: [
        { id: 'plan', specialist: 'plan', name: 'Planner', skipped: false, state: 'done' },
        { id: 'code', specialist: 'coder', name: 'Coder', skipped: false, state: 'active' },
        {
          id: 'review',
          specialist: 'reviewer',
          name: 'Reviewer',
          skipped: true,
          state: 'upcoming',
        },
      ],
    });
    render(<RunHeader run={run} api={api} now={0} onError={() => undefined} />);
    open();
    fireEvent.click(box('Run step Reviewer (review)'));
    await waitFor(() => expect(api.skipStep).toHaveBeenCalledWith('run1', 'review', false));
  });
});

describe('skip step on the group screen', () => {
  const steps = (skippedReview = false) => [
    { id: 'plan', specialist: 'plan', name: 'Planner', skipped: false, state: 'done' as const },
    { id: 'code', specialist: 'coder', name: 'Coder', skipped: false, state: 'active' as const },
    {
      id: 'review',
      specialist: 'reviewer',
      name: 'Reviewer',
      skipped: skippedReview,
      state: 'upcoming' as const,
    },
  ];
  const onStep = (stepId: string, status: 'running' | 'queued' = 'queued') => {
    const base = topologyOf();
    return {
      ...base,
      steps: base.steps.map((step) => ({
        ...step,
        groups: step.id === stepId ? [{ slug: 'login', title: 'Sign-in', status }] : [],
      })),
    };
  };
  const screenOf = (
    run: ReturnType<typeof runView>,
    api = fakeApi(),
    row: Parameters<typeof GroupScreen>[0]['row'] = groupRow(),
    onError: (message: string) => void = () => undefined,
  ) =>
    render(
      <GroupScreen
        api={api}
        runId="run1"
        row={row}
        run={run}
        draftKey="run1/login"
        drafts={{}}
        onDraft={() => undefined}
        onClearDrafts={() => undefined}
        onError={onError}
      />,
    );
  const button = () => screen.queryByRole('button', { name: 'Skip step' });

  it('skips a running step after the confirmation', async () => {
    const api = fakeApi();
    screenOf(runView(), api);
    fireEvent.click(button()!);
    const dialog = await screen.findByRole('alertdialog');
    expect(api.skipStep).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByText('Skip step'));
    await waitFor(() => expect(api.skipStep).toHaveBeenCalledWith('run1', 'code', true));
  });

  it('does not skip when the confirmation is declined', async () => {
    const api = fakeApi();
    screenOf(runView(), api);
    fireEvent.click(button()!);
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByText('Do not skip'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.skipStep).not.toHaveBeenCalled();
  });

  it('skips the step the group waits for, not the step of its last attempt, without a dialog', async () => {
    const api = fakeApi();
    screenOf(
      runView({ topology: onStep('review'), steps: steps() }),
      api,
      groupRow({ status: 'queued' }),
    );
    fireEvent.click(button()!);
    await waitFor(() => expect(api.skipStep).toHaveBeenCalledWith('run1', 'review', true));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('warns that the step is skipped for all groups when the run has several', async () => {
    const api = fakeApi();
    const run = runView({
      topology: onStep('review'),
      steps: steps(),
      groups: [groupRow({ status: 'queued' }), groupRow({ slug: 'other', title: 'Another one' })],
    });
    screenOf(run, api, groupRow({ status: 'queued' }));
    fireEvent.click(button()!);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/for all groups of the run/)).toBeTruthy();
    expect(api.skipStep).not.toHaveBeenCalled();
  });

  it('has no button for a merged group, a skipped step or a system step', () => {
    const merged = runView({
      topology: {
        ...onStep('none'),
        merged: [{ slug: 'login', title: 'Sign-in', status: 'merged' }],
      },
    });
    screenOf(merged, fakeApi(), groupRow({ status: 'merged' }));
    expect(button()).toBeNull();
    cleanup();
    screenOf(
      runView({ topology: onStep('review'), steps: steps(true) }),
      fakeApi(),
      groupRow({ status: 'failed' }),
    );
    expect(button()).toBeNull();
    cleanup();
    screenOf(runView({ groups: [], system: [systemRow('split')] }), fakeApi(), systemRow('split'));
    expect(button()).toBeNull();
  });

  it('shows the refusal of the daemon and enables the button again', async () => {
    const api = fakeApi();
    api.skipStep = vi.fn(async () => {
      throw new Error('step `code` is refused');
    });
    const onError = vi.fn();
    screenOf(
      runView({ topology: onStep('code', 'queued'), steps: steps() }),
      api,
      groupRow(),
      onError,
    );
    fireEvent.click(button()!);
    await waitFor(() => expect(onError).toHaveBeenCalledWith('step `code` is refused'));
    await waitFor(() => expect((button() as HTMLButtonElement).disabled).toBe(false));
  });
});
