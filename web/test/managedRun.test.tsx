// @vitest-environment jsdom
import { TextDecoder } from 'node:util';
import i18n from 'i18next';
import { afterEach, expect, it, vi } from 'vitest';

import type { ManagedStepView, ObservationsView } from '../../src/feature/runs/types/index.ts';
import { panel } from '../../src/presentation/web/errors.ts';
import {
  parseClientMessage,
  type LiveClient,
  type ReadTopic,
} from '../../src/presentation/web/live/protocol.ts';
import { Topics as ServerTopics } from '../../src/presentation/web/live/topics.ts';
import { GroupScreen } from '../src/features/runs/group/GroupScreen.tsx';
import type { GroupScreenProps } from '../src/features/runs/group/screen/types.ts';
import { ApiError } from '../src/shared/api/api.ts';
import { liveTopics, TOPIC_POLL_MS } from '../src/shared/api/live/topics.ts';
import { formatRoute } from '../src/shared/lib/nav/route.ts';
import { en } from '../src/shared/i18n/locales/en.ts';
import { es } from '../src/shared/i18n/locales/es.ts';
import { ru } from '../src/shared/i18n/locales/ru.ts';
import { zh } from '../src/shared/i18n/locales/zh.ts';
import { fakeApi, groupRow, groupView } from './fixtures.ts';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from './render.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const check = {
  id: 'r1',
  checkId: 'parser',
  attempt: 1,
  scope: 'target',
  outcome: 'passed',
  freshness: 'stale',
  log: 'available',
  rerunnable: false,
} as const;

const liveDiff = {
  readAt: Date.UTC(2026, 11, 18, 7, 24),
  counts: { total: 2, staged: 1, unstaged: 1, untracked: 1 },
};

function managed(overrides: Partial<ManagedStepView> = {}): ManagedStepView {
  return {
    revision: 14,
    planRevision: 'plan-1',
    step: 'code',
    phase: 'active',
    status: 'running',
    reason: 'Waiting for clean exit',
    units: [
      {
        id: 'old',
        goal: 'Parser',
        criteria: ['Reject invalid input'],
        status: 'accepted',
        handoff: { seq: 1, revision: 'old-rev', receiptIds: [check.id], paths: ['historical.ts'] },
      },
      {
        id: 'next',
        goal: 'Render output',
        criteria: ['Escape markup'],
        status: 'planned',
        handoff: null,
      },
    ],
    currentUnitId: 'next',
    claim: { summary: 'All criteria were met', accepted: false },
    checks: [check],
    actions: ['pause'],
    time: {
      wallMs: 200,
      activeMs: null,
      queueMs: 0,
      pausedMs: null,
      inputTokens: null,
      outputTokens: 0,
    },
    budget: { attempts: 2, wallMs: 900, agentMs: 0, tokens: null },
    ...overrides,
  };
}

function observations(value?: ManagedStepView, group = 'login', attempt = 1): ObservationsView {
  return {
    v: 1,
    runId: 'run1',
    group,
    status: 'off',
    attempt,
    observations: null,
    references: [],
    unknownFields: [],
    ...(value ? { managed: value } : {}),
  };
}

function props(
  api: GroupScreenProps['api'],
  overrides: Partial<GroupScreenProps> = {},
): GroupScreenProps {
  return {
    api,
    runId: 'run1',
    row: groupRow(),
    openStep: 'code',
    connection: 'live',
    draftKey: 'run1/login',
    drafts: {},
    onDraft: vi.fn(),
    onClearDrafts: vi.fn(),
    onError: vi.fn(),
    evidenceHref: (step, attempt, receipt) =>
      formatRoute({
        view: 'runs',
        run: 'run1',
        group: 'login',
        step,
        attempt,
        tab: receipt ? 'artifacts' : null,
        ...(receipt ? { receipt } : {}),
      }),
    ...overrides,
  };
}

const managedCancel = () =>
  screen.getByRole<HTMLButtonElement>('button', {
    name: en.managedRun.action.cancel,
    hidden: true,
  });
const managedConfirm = () =>
  within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirm' });
const legacyCancel = () =>
  screen.queryByRole<HTMLButtonElement>('button', { name: 'Cancel', hidden: true });
const legacyConfirm = () =>
  within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel group' });

function connectGroupTopic(server: ServerTopics) {
  const client: LiveClient = {
    actor: 'operator',
    send: (message) => {
      liveTopics.message(message);
    },
  };
  liveTopics.opened((raw) => {
    const message = parseClientMessage(JSON.stringify(raw));
    if ('op' in message && (message.op !== 'subscribe' || message.topic.kind === 'group')) {
      server.handle(client, message);
    }
    return true;
  });
  return () => {
    cleanup();
    liveTopics.detach();
    server.drop(client);
    server.stop();
  };
}

it('separates accepted evidence from an unconfirmed claim and unknown from measured zero', async () => {
  const api = fakeApi({ runObservations: vi.fn(async () => observations(managed({ liveDiff }))) });
  render(<GroupScreen {...props(api)} />);
  const panel = await screen.findByRole('region', { name: 'Managed implementation' });
  expect(within(panel).getByText('Unconfirmed specialist report')).toBeTruthy();
  expect(within(panel).getByText('All criteria were met')).toBeTruthy();
  expect(within(panel).getByText(/Historical changes · handoff #1 · old-rev/)).toBeTruthy();
  expect(within(panel).getByText('historical.ts')).toBeTruthy();
  expect(within(panel).getByText('Live changes in the worktree')).toBeTruthy();
  expect(panel.querySelector('time')?.dateTime).toBe('2026-12-18T07:24:00.000Z');
  expect(within(panel).getByText('Distinct changed paths').nextElementSibling?.textContent).toBe(
    '2',
  );
  expect(within(panel).getByText('Measured active time').nextElementSibling?.textContent).toBe(
    'Unknown',
  );
  expect(within(panel).getByText('Queue time').nextElementSibling?.textContent).toBe('0 ms');
  expect(within(panel).getByText('Remaining budget (not an estimate)')).toBeTruthy();
  expect(screen.getByText('Result: Passed')).toBeTruthy();
  expect(screen.getByText('Freshness: Stale')).toBeTruthy();
  expect(api.runOperator).not.toHaveBeenCalled();
});

it('P9-14: renders 4/Unknown and 4/0 as different measurements', async () => {
  const sample = (outputTokens: number | null) =>
    observations(managed({ liveDiff, time: { ...managed().time, inputTokens: 4, outputTokens } }));
  const api = fakeApi({
    runObservations: vi.fn().mockResolvedValueOnce(sample(null)).mockResolvedValue(sample(0)),
  });
  render(<GroupScreen {...props(api)} />);
  const panel = await screen.findByRole('region', { name: en.managedRun.title });
  const counter = (key: 'inputTokens' | 'outputTokens') =>
    within(panel).getByText(en.managedRun.time[key]).nextElementSibling?.textContent;
  expect(counter('inputTokens')).toBe('4');
  expect(counter('outputTokens')).toBe(en.managedRun.unknown);
  fireEvent.click(within(panel).getByRole('button', { name: en.managedRun.liveDiff.refresh }));
  await waitFor(() => expect(counter('outputTokens')).toBe('0'));
  expect(counter('inputTokens')).toBe('4');
});

it('refreshes only the current sample and never shows it on an explicit attempt route', async () => {
  const runObservations = vi
    .fn()
    .mockResolvedValueOnce(observations(managed({ liveDiff: { ...liveDiff, counts: null } })))
    .mockResolvedValue(observations(managed({ liveDiff })));
  const api = fakeApi({ runObservations });
  const input = props(api, { tab: 'changes', onTab: vi.fn() });
  const { rerender } = render(<GroupScreen {...input} />);
  expect(await screen.findByText(/Live changes are unknown/)).toBeTruthy();
  const changes = screen.getByRole('tabpanel', { name: 'Changes' });
  expect(within(changes).getByText(en.managedRun.committedChanges)).toBeTruthy();
  expect(within(changes).queryByText(en.managedRun.liveChanges)).toBeNull();
  expect(screen.queryByText(en.managedRun.liveUnavailable)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh live changes' }));
  expect(await screen.findByText('Distinct changed paths')).toBeTruthy();
  expect(screen.getAllByText(en.managedRun.liveDiff.title)).toHaveLength(1);
  expect(runObservations).toHaveBeenLastCalledWith(
    { runId: 'run1', group: 'login', step: 'code' },
    expect.any(AbortSignal),
  );
  rerender(<GroupScreen {...input} openAttempt={1} />);
  expect(await screen.findByText('historical.ts')).toBeTruthy();
  expect(screen.queryByText(en.managedRun.liveDiff.title)).toBeNull();
  expect(screen.queryByText(en.managedRun.liveUnavailable)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Refresh live changes' })).toBeNull();
  expect(api.runOperator).not.toHaveBeenCalled();
});

it('keeps both legacy actions out of a managed group while its projections are pending or stale', async () => {
  const projection = Promise.withResolvers<ReturnType<typeof groupView>>();
  const first = Promise.withResolvers<ObservationsView>();
  const refreshed = Promise.withResolvers<ObservationsView>();
  const runObservations = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValue(refreshed.promise);
  const api = fakeApi({ group: vi.fn(() => projection.promise), runObservations });
  const input = props(api);
  const { rerender } = render(<GroupScreen {...input} />);
  const actions = /^(Cancel|Cancel managed work|Continue)$/;
  expect(screen.queryAllByRole('button', { name: actions })).toHaveLength(0);
  await act(async () =>
    projection.resolve(
      groupView({
        unitPlan: { stepId: 'code', state: 'waiting', cursor: 0, units: [] },
        implementationContinuation: {
          state: 'ready',
          attemptSeq: 1,
          reason: 'ready_to_continue',
          automatic: false,
          canContinue: true,
        },
      }),
    ),
  );
  expect(screen.getByRole('region', { name: 'Implementation recovery' })).toBeTruthy();
  expect(screen.queryAllByRole('button', { name: actions })).toHaveLength(0);
  await act(async () => first.resolve(observations(managed({ actions: ['cancel', 'continue'] }))));
  expect(screen.getAllByRole('button', { name: actions })).toHaveLength(2);

  rerender(<GroupScreen {...input} connection="reconnecting" />);
  for (const button of screen.getAllByRole<HTMLButtonElement>('button', { name: actions })) {
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
  }
  expect(screen.queryByRole('alertdialog')).toBeNull();
  // The group hint still targets code without the explicit step address.
  rerender(<GroupScreen {...input} openStep={null} />);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Continue' }).disabled).toBe(true);
  expect(api.runOperator).not.toHaveBeenCalled();
  await act(async () =>
    refreshed.resolve(observations(managed({ revision: 15, actions: ['cancel', 'continue'] }))),
  );
  const proceed = screen.getByRole<HTMLButtonElement>('button', { name: 'Continue' });
  expect(proceed.disabled).toBe(false);
  fireEvent.click(proceed);
  expect(api.runOperator).toHaveBeenCalledExactlyOnceWith({
    runId: 'run1',
    group: 'login',
    step: 'code',
    action: 'continue',
    expectedRevision: 15,
    key: expect.any(String),
  });
  expect(api.retry).not.toHaveBeenCalled();
  expect(api.cancel).not.toHaveBeenCalled();
});

it('invalidates an open legacy confirmation and uses the managed Cancel revision instead', async () => {
  const api = fakeApi({
    runObservations: vi.fn(async () => observations(managed({ actions: ['cancel'] }))),
  });
  const input = props(api);
  const { rerender } = render(<GroupScreen {...input} openStep={null} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  const legacyConfirm = within(await screen.findByRole('alertdialog')).getByRole('button', {
    name: 'Cancel group',
  });
  rerender(<GroupScreen {...input} />);
  fireEvent.click(legacyConfirm);
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(api.cancel).not.toHaveBeenCalled();

  fireEvent.click(await screen.findByRole('button', { name: 'Cancel managed work' }));
  fireEvent.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Confirm' }),
  );
  await waitFor(() =>
    expect(api.runOperator).toHaveBeenCalledExactlyOnceWith({
      runId: 'run1',
      group: 'login',
      step: 'code',
      action: 'cancel',
      expectedRevision: 14,
      key: expect.any(String),
    }),
  );
  expect(api.cancel).not.toHaveBeenCalled();
});

it('P9-02/P9-18: opening review explicitly does not retarget to pending code or expose legacy Cancel', async () => {
  const api = fakeApi({
    group: vi.fn(async () =>
      groupView({
        status: 'queued',
        cancelRoute: 'operator',
        unitPlan: { stepId: 'code', state: 'waiting', cursor: 0, units: [] },
      }),
    ),
    runObservations: vi.fn(async () => observations()),
  });
  render(
    <GroupScreen
      {...props(api, { openStep: 'review', row: groupRow({ step: 'review', status: 'queued' }) })}
    />,
  );
  await waitFor(() =>
    expect(api.runObservations).toHaveBeenCalledWith(
      { runId: 'run1', group: 'login', step: 'review' },
      expect.any(AbortSignal),
    ),
  );
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Cancel managed work' })).toBeNull();
  expect(api.runObservations).toHaveBeenCalledTimes(1);
  expect(api.cancel).not.toHaveBeenCalled();
});

it.each([null, 'code'] as const)(
  'P9-18: selects pending managed code from %s, not the last review row',
  async (openStep) => {
    const api = fakeApi({
      group: vi.fn(async () =>
        groupView({
          status: 'queued',
          cancelRoute: 'operator',
          unitPlan: { stepId: 'code', state: 'ready', cursor: 0, units: [] },
        }),
      ),
      runObservations: vi.fn(async () =>
        observations(managed({ status: 'queued', actions: ['cancel'] })),
      ),
    });
    render(
      <GroupScreen
        {...props(api, { openStep, row: groupRow({ step: 'review', status: 'queued' }) })}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel managed work' }));
    expect(api.runObservations).toHaveBeenCalledWith(
      { runId: 'run1', group: 'login', step: 'code' },
      expect.any(AbortSignal),
    );
    const confirm = within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Confirm',
    });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(api.runOperator).toHaveBeenCalledExactlyOnceWith({
        runId: 'run1',
        group: 'login',
        step: 'code',
        action: 'cancel',
        expectedRevision: 14,
        key: expect.any(String),
      }),
    );
    expect(api.cancel).not.toHaveBeenCalled();
  },
);

it('P9-40: the ordinary group address uses the standalone step hint before the first writer', async () => {
  const api = fakeApi({
    group: vi.fn(async () =>
      groupView({
        status: 'waiting',
        cancelRoute: 'operator',
        managedCancelStep: 'code',
        attempts: [],
      }),
    ),
    runObservations: vi.fn(async () =>
      observations(managed({ status: 'queued', actions: ['cancel'] })),
    ),
  });
  const row = groupRow({ step: null, stepName: null, status: 'waiting' });
  render(<GroupScreen {...props(api, { openStep: null, row })} />);
  await waitFor(() => expect(managedCancel().disabled).toBe(false));
  expect(api.runObservations).toHaveBeenCalledWith(
    { runId: 'run1', group: 'login', step: 'code' },
    expect.any(AbortSignal),
  );
  expect(legacyCancel()).toBeNull();
  fireEvent.click(managedCancel());
  await act(async () => fireEvent.click(managedConfirm()));
  expect(api.runOperator).toHaveBeenCalledExactlyOnceWith({
    runId: 'run1',
    group: 'login',
    step: 'code',
    action: 'cancel',
    expectedRevision: 14,
    key: expect.any(String),
  });
  expect(api.cancel).not.toHaveBeenCalled();
});

it('P9-02: restores authorized group Cancel on running review, but not an open confirmation across reconnect', async () => {
  const review = groupView({
    cancelRoute: 'legacy',
    unitPlan: { stepId: 'code', state: 'ready', cursor: 1, units: [] },
  });
  const sample = Promise.withResolvers<ReturnType<typeof groupView>>();
  const group = vi.fn().mockResolvedValueOnce(review).mockReturnValue(sample.promise);
  const api = fakeApi({ group });
  const input = props(api, { openStep: null, row: groupRow({ step: 'review' }) });
  const { rerender } = render(<GroupScreen {...input} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  const confirm = within(await screen.findByRole('alertdialog')).getByRole('button', {
    name: 'Cancel group',
  });

  rerender(<GroupScreen {...input} connection="reconnecting" />);
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  rerender(<GroupScreen {...input} />);
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  await act(async () => sample.resolve(review));
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(api.cancel).not.toHaveBeenCalled();

  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  fireEvent.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel group' }),
  );
  await waitFor(() => expect(api.cancel).toHaveBeenCalledExactlyOnceWith('run1', 'login'));
  expect(api.runOperator).not.toHaveBeenCalled();
});

it.each([false, true])(
  'P9-28: waits for fresh access after reconnect, grant=%s',
  async (granted) => {
    const review = groupView({ cancelRoute: 'legacy' });
    const user = {
      actor: 'user' as const,
      userId: 'operator',
      conditional: [],
      repositories: null,
    };
    const loadRights =
      Promise.withResolvers<Awaited<ReturnType<GroupScreenProps['api']['accessMe']>>>();
    const api = fakeApi({
      group: vi.fn(async () => review),
      accessMe: vi
        .fn()
        .mockResolvedValueOnce({ ...user, repository: null, actions: ['run.read', 'run.cancel'] })
        .mockReturnValue(loadRights.promise),
    });
    const input = props(api, { openStep: null, row: groupRow({ step: 'review' }) });
    const { rerender } = render(<GroupScreen {...input} />);
    const cancel = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel', hidden: true });
    await waitFor(() => expect(cancel().disabled).toBe(false));
    fireEvent.click(cancel());
    const confirm = within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Cancel group',
    });
    rerender(<GroupScreen {...input} connection="reconnecting" />);
    rerender(<GroupScreen {...input} />);
    await screen.findByRole('button', { name: 'Cancel', hidden: true });
    expect(cancel().disabled).toBe(true);
    expect(api.accessMe).toHaveBeenCalledTimes(2);
    await act(async () =>
      loadRights.resolve({
        ...user,
        repository: null,
        actions: granted ? ['run.read', 'run.cancel'] : ['run.read'],
      }),
    );
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(cancel().disabled).toBe(!granted);
    expect(api.cancel).not.toHaveBeenCalled();
    if (granted) {
      fireEvent.click(cancel());
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel group' }),
      );
      await waitFor(() => expect(api.cancel).toHaveBeenCalledExactlyOnceWith('run1', 'login'));
    }
  },
);

it('P9-22: same revision and actions on reconnect do not revive a managed confirmation', async () => {
  const sample = () => observations(managed({ actions: ['cancel'] }));
  const api = fakeApi({ runObservations: vi.fn(async () => sample()) });
  const input = props(api);
  const { rerender } = render(<GroupScreen {...input} />);
  const open = () =>
    screen.getByRole<HTMLButtonElement>('button', {
      name: 'Cancel managed work',
      hidden: true,
    });
  const confirmation = () =>
    within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirm' });
  await waitFor(() => expect(open().disabled).toBe(false));
  fireEvent.click(open());
  const obsolete = confirmation();
  rerender(<GroupScreen {...input} connection="reconnecting" />);
  expect(open().disabled).toBe(true);
  rerender(<GroupScreen {...input} />);
  await waitFor(() => expect(open().disabled).toBe(false));
  await act(async () => fireEvent.click(obsolete));
  expect(api.runOperator).not.toHaveBeenCalled();
  fireEvent.click(open());
  const fresh = confirmation();
  fireEvent.click(fresh);
  fireEvent.click(fresh);
  await waitFor(() =>
    expect(api.runOperator).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        action: 'cancel',
        step: 'code',
        expectedRevision: 14,
        key: expect.any(String),
      }),
    ),
  );
});

it('P9-32/P9-39: real topic producer restores the same group, but not its open legacy confirm', async () => {
  const review = groupView({ cancelRoute: 'legacy' });
  const read = vi
    .fn(async () => structuredClone(review))
    .mockResolvedValueOnce(review)
    .mockRejectedValueOnce(panel('not_found', 'group read failed', 'runs.unknown'));
  const server = new ServerTopics(read);
  const disconnect = connectGroupTopic(server);
  const signal = () => act(async () => server.signal({ event: 'run', runId: 'run1' }));
  try {
    const api = fakeApi();
    const input = props(api, { openStep: null, row: groupRow({ step: 'review' }) });
    render(<GroupScreen {...input} />);
    await waitFor(() => expect(legacyCancel()?.disabled).toBe(false));
    fireEvent.click(legacyCancel()!);
    const obsolete = legacyConfirm();
    await signal();
    expect(input.onError).toHaveBeenCalledWith('group read failed');
    expect(legacyCancel()).toBeNull();
    await signal();
    expect(read).toHaveBeenCalledTimes(3);
    await act(async () => fireEvent.click(obsolete));
    expect(api.cancel).not.toHaveBeenCalled();
    fireEvent.click(legacyCancel()!);
    fireEvent.click(legacyConfirm());
    await waitFor(() => expect(api.cancel).toHaveBeenCalledExactlyOnceWith('run1', 'login'));
  } finally {
    disconnect();
  }
});

it('P9-42: system Cancel requires a fresh group even when access grants it', async () => {
  const view = groupView({ slug: 'split' });
  const server = new ServerTopics(
    vi
      .fn(async () => view)
      .mockResolvedValueOnce(view)
      .mockRejectedValueOnce(panel('not_found', 'system read failed', 'runs.unknown')),
  );
  const disconnect = connectGroupTopic(server);
  const signal = () => act(async () => server.signal({ event: 'run', runId: 'run1' }));
  try {
    const api = fakeApi();
    const row = { ...groupRow({ slug: 'split', step: 'plan' }), kind: 'split' } as const;
    const input = props(api, { openStep: null, row });
    render(<GroupScreen {...input} />);
    await waitFor(() => expect(legacyCancel()?.disabled).toBe(false));
    await signal();
    expect(input.onError).toHaveBeenCalledWith('system read failed');
    expect(legacyCancel()).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.cancel).not.toHaveBeenCalled();
    await signal();
    expect(legacyCancel()?.disabled).toBe(false);
    fireEvent.click(legacyCancel()!);
    await act(async () => fireEvent.click(legacyConfirm()));
    expect(api.cancel).toHaveBeenCalledExactlyOnceWith('run1', 'split');
    expect(api.runOperator).not.toHaveBeenCalled();
  } finally {
    disconnect();
  }
});

it('P9-43: retries access after reconnect without using an old grant or old dialog', async () => {
  const grant = {
    actor: 'user' as const,
    userId: 'operator',
    conditional: [],
    repositories: null,
    repository: null,
    actions: ['run.read', 'run.cancel'],
  } satisfies Awaited<ReturnType<GroupScreenProps['api']['accessMe']>>;
  const fresh = Promise.withResolvers<typeof grant>();
  const accessMe = vi
    .fn()
    .mockResolvedValueOnce(grant)
    .mockRejectedValueOnce(new ApiError(503, 'access read down'))
    .mockReturnValueOnce(fresh.promise);
  const api = fakeApi({ accessMe, group: vi.fn(async () => groupView({ cancelRoute: 'legacy' })) });
  const input = props(api, { openStep: null });
  const { rerender } = render(<GroupScreen {...input} />);
  await waitFor(() => expect(legacyCancel()?.disabled).toBe(false));
  fireEvent.click(legacyCancel()!);
  const obsolete = legacyConfirm();
  rerender(<GroupScreen {...input} connection="reconnecting" />);
  rerender(<GroupScreen {...input} />);
  await waitFor(() => expect(legacyCancel()?.disabled).toBe(true));
  await act(async () => fireEvent.click(obsolete));
  expect(api.cancel).not.toHaveBeenCalled();
  const retry = await screen.findByRole('button', { name: en.access.retryRead });
  fireEvent.click(retry);
  expect(accessMe).toHaveBeenCalledTimes(3);
  expect(legacyCancel()?.disabled).toBe(true);
  fireEvent.click(legacyCancel()!);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(api.cancel).not.toHaveBeenCalled();
  await act(async () => fresh.resolve(grant));
  expect(legacyCancel()?.disabled).toBe(false);
  expect(screen.queryByRole('button', { name: en.access.retryRead })).toBeNull();
  fireEvent.click(legacyCancel()!);
  await act(async () => fireEvent.click(legacyConfirm()));
  expect(api.cancel).toHaveBeenCalledExactlyOnceWith('run1', 'login');
});

it.each([false, true])(
  'P9-41: HTTP poll leaves intent intact; confirming while pending=%s',
  async (pending) => {
    vi.useFakeTimers();
    const initial = groupView({ cancelRoute: 'operator', managedCancelStep: 'code' });
    const source = { value: initial };
    const group = vi.fn(async () => structuredClone(source.value));
    const fresh = Promise.withResolvers<ObservationsView>();
    const sample = () => observations(managed({ actions: ['cancel'] }));
    const runObservations = vi
      .fn(async () => sample())
      .mockResolvedValueOnce(sample())
      .mockReturnValueOnce(fresh.promise);
    const api = fakeApi({ group, runObservations });
    const poll = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(TOPIC_POLL_MS);
      });
    try {
      liveTopics.polling();
      await act(async () => {
        render(<GroupScreen {...props(api, { connection: 'polling' })} />);
      });
      expect(managedCancel().disabled).toBe(false);
      fireEvent.click(managedCancel());
      const original = managedConfirm();
      await poll();
      expect(group).toHaveBeenCalledTimes(2);
      expect(runObservations).toHaveBeenCalledTimes(1);
      source.value = { ...initial, warnings: ['unrelated warning'] };
      await poll();
      expect(runObservations).toHaveBeenCalledTimes(2);
      expect(managedCancel().disabled).toBe(true);
      if (pending) {
        await act(async () => fireEvent.click(original));
        expect(screen.getByText(en.managedRun.cancelExpired)).toBeTruthy();
        expect(api.runOperator).not.toHaveBeenCalled();
      }
      await act(async () => fresh.resolve(sample()));
      expect(managedCancel().disabled).toBe(false);
      if (pending) fireEvent.click(managedCancel());
      await act(async () => fireEvent.click(pending ? managedConfirm() : original));
      expect(api.runOperator).toHaveBeenCalledExactlyOnceWith({
        runId: 'run1',
        group: 'login',
        step: 'code',
        action: 'cancel',
        expectedRevision: 14,
        key: expect.any(String),
      });
      expect(api.cancel).not.toHaveBeenCalled();
    } finally {
      cleanup();
      liveTopics.detach();
      vi.useRealTimers();
    }
  },
);

it.each(['revision', 'grant', 'scope', 'read error'] as const)(
  'P9-41: a changed %s irreversibly invalidates a managed confirmation',
  async (change) => {
    const initial = groupView({ cancelRoute: 'operator', managedCancelStep: 'code' });
    let version = 0;
    const group = vi.fn(async () => ({ ...initial, warnings: [String(version)] }));
    const sample = () => observations(managed({ actions: ['cancel'] }));
    const runObservations = vi.fn(async () => sample());
    if (change === 'revision')
      runObservations
        .mockResolvedValueOnce(sample())
        .mockResolvedValueOnce(observations(managed({ actions: ['cancel'], revision: 15 })));
    if (change === 'grant')
      runObservations
        .mockResolvedValueOnce(sample())
        .mockResolvedValueOnce(observations(managed({ actions: [] })));
    if (change === 'read error')
      runObservations
        .mockResolvedValueOnce(sample())
        .mockRejectedValueOnce(new ApiError(503, 'failed'));
    const api = fakeApi({ group, runObservations });
    vi.useFakeTimers();
    const tick = async () => {
      version += 1;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(TOPIC_POLL_MS);
      });
    };
    try {
      const input = props(api, { connection: 'polling' });
      liveTopics.polling();
      const { rerender } = render(<GroupScreen {...input} />);
      await act(async () => {});
      fireEvent.click(managedCancel());
      const obsolete = managedConfirm();
      if (change === 'scope') {
        rerender(<GroupScreen {...input} openStep="review" />);
        await act(async () => {});
        expect(runObservations).toHaveBeenLastCalledWith(
          { runId: 'run1', group: 'login', step: 'review' },
          expect.any(AbortSignal),
        );
        rerender(<GroupScreen {...input} />);
        await act(async () => {});
      } else {
        await tick();
        expect(runObservations).toHaveBeenCalledTimes(2);
        await tick();
        expect(runObservations).toHaveBeenCalledTimes(3);
      }
      expect(managedCancel().disabled).toBe(false);
      await act(async () => fireEvent.click(obsolete));
      expect(api.runOperator).not.toHaveBeenCalled();
      fireEvent.click(managedCancel());
      await act(async () => fireEvent.click(managedConfirm()));
      expect(api.runOperator).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          step: 'code',
          action: 'cancel',
          expectedRevision: 14,
          key: expect.any(String),
        }),
      );
    } finally {
      cleanup();
      liveTopics.detach();
      vi.useRealTimers();
    }
  },
);

it('shows a managed step awaiting a plan, but neither off nor a different step gets a panel', async () => {
  const read = vi.fn(async ({ step }: { step: string }) =>
    step === 'code'
      ? observations(managed({ phase: 'awaiting-plan', units: [], actions: [], checks: [] }))
      : observations(),
  );
  const api = fakeApi({ runObservations: read });
  const { rerender } = render(<GroupScreen {...props(api)} />);
  expect(await screen.findByText('Waiting for a structured plan')).toBeTruthy();
  expect(screen.getByText('No verification receipts')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
  rerender(<GroupScreen {...props(api, { openStep: 'review' })} />);
  await waitFor(() =>
    expect(read).toHaveBeenLastCalledWith(
      { runId: 'run1', group: 'login', step: 'review' },
      expect.any(AbortSignal),
    ),
  );
  expect(screen.queryByRole('region', { name: 'Managed implementation' })).toBeNull();
});

it('reads both streams by byte offset for the old attempt and links back to that exact row', async () => {
  vi.stubGlobal('TextDecoder', TextDecoder);
  const a = groupView().attempts[0]!;
  const api = fakeApi({
    group: vi.fn(async () => groupView({ attempts: [a, { ...a, seq: 2 }] })),
    runObservations: vi.fn(async () => observations(managed())),
    runCheckOutput: vi.fn(async ({ stream, offset }) => {
      const chunks = stream === 'stdout' ? [[0xe2], [0x82, 0xac]] : [[65], [66]];
      const bytes = chunks[offset === 0 ? 0 : 1]!;
      return {
        logRef: 'saved',
        stream,
        offset,
        nextOffset: offset + bytes.length,
        eof: offset > 0,
        base64: btoa(String.fromCharCode(...bytes)),
        complete: true,
        losses: [],
      };
    }),
  });
  const input = props(api, { openAttempt: 1 });
  const { rerender } = render(
    <GroupScreen {...input} receipt="r1" tab="artifacts" onTab={vi.fn()} />,
  );
  const output = await screen.findByRole('region', { name: 'Saved check output' });
  expect(api.runObservations).toHaveBeenCalledWith(
    { runId: 'run1', group: 'login', step: 'code', attempt: 1 },
    expect.any(AbortSignal),
  );
  expect(document.activeElement).toBe(
    within(output).getByRole('heading', { name: 'parser · attempt #1' }),
  );
  expect(
    within(output).getByRole('link', { name: 'Back to attempt #1' }).getAttribute('href'),
  ).toBe('#runs/run1/login/code?attempt=1');
  for (const label of ['Standard output (stdout)', 'Standard error (stderr)']) {
    const more = within(output).getByRole<HTMLButtonElement>('button', {
      name: `Read more: ${label}`,
    });
    await waitFor(() => expect(more.disabled).toBe(false));
    fireEvent.click(more);
  }
  expect(await within(output).findByText('€')).toBeTruthy();
  expect(await within(output).findByText('AB')).toBeTruthy();
  const calls = vi
    .mocked(api.runCheckOutput)
    .mock.calls.map(([query]) => [query.stream, query.attempt, query.offset]);
  expect(calls).toEqual([
    ['stdout', 1, 0],
    ['stderr', 1, 0],
    ['stdout', 1, 1],
    ['stderr', 1, 1],
  ]);
  rerender(<GroupScreen {...input} tab={null} onTab={vi.fn()} />);
  const row = await screen.findByRole('button', { name: /attempt 1/i });
  expect(row.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(row);
  expect(api.runOperator).not.toHaveBeenCalled();
});

it('P10-03/10: a late historical page cannot overwrite another receipt; empty and lost are distinct', async () => {
  vi.stubGlobal('TextDecoder', TextDecoder);
  const a = groupView().attempts[0]!;
  const newer = { ...check, id: 'r2', checkId: 'new-parser', attempt: 2 };
  const historical =
    Promise.withResolvers<Awaited<ReturnType<GroupScreenProps['api']['runCheckOutput']>>>();
  const api = fakeApi({
    group: vi.fn(async () => groupView({ attempts: [a, { ...a, seq: 2 }] })),
    runObservations: vi.fn(async ({ attempt }) =>
      observations(managed({ checks: [attempt === 2 ? newer : check] }), 'login', attempt),
    ),
    runCheckOutput: vi.fn(async ({ stream, offset, attempt }) => {
      if (attempt === 1 && stream === 'stdout') return historical.promise;
      const overflow = attempt === 2 && stream === 'stdout';
      return {
        logRef: `sealed-${attempt}`,
        stream,
        offset,
        nextOffset: offset,
        eof: true,
        base64: '',
        complete: !overflow,
        losses: overflow ? ['overflow'] : [],
      };
    }),
  });
  const input = props(api, { tab: 'artifacts', onTab: vi.fn() });
  const { rerender } = render(<GroupScreen {...input} openAttempt={1} receipt="r1" />);
  await waitFor(() => expect(api.runCheckOutput).toHaveBeenCalledTimes(2));
  const first = vi
    .mocked(api.runCheckOutput)
    .mock.calls.find(([query]) => query.stream === 'stdout')!;
  expect(first[0]).toMatchObject({ receiptId: 'r1', attempt: 1, offset: 0 });
  rerender(<GroupScreen {...input} openAttempt={2} receipt="r2" />);
  await screen.findByRole('heading', { name: 'new-parser · attempt #2' });
  await waitFor(() => expect(api.runCheckOutput).toHaveBeenCalledTimes(4));
  expect(first[1]?.aborted).toBe(true);
  await act(async () =>
    historical.resolve({
      logRef: 'sealed-1',
      stream: 'stdout',
      offset: 0,
      nextOffset: 6,
      eof: true,
      base64: btoa('old!!!'),
      complete: true,
      losses: [],
    }),
  );
  expect(screen.queryByText('old!!!')).toBeNull();
  try {
    for (const [lang, locale] of [
      ['en', en],
      ['ru', ru],
      ['es', es],
      ['zh', zh],
    ] as const) {
      await act(async () => {
        await i18n.changeLanguage(lang);
      });
      const stdout = within(screen.getByRole('region', { name: locale.managedRun.stdout }));
      expect(
        stdout.getByText(`${locale.managedRun.truncated} ${locale.managedRun.loss.overflow}`),
      ).toBeTruthy();
      expect(stdout.queryByText(locale.managedRun.emptyOutput)).toBeNull();
      const stderr = within(screen.getByRole('region', { name: locale.managedRun.stderr }));
      expect(stderr.getByText(locale.managedRun.emptyOutput)).toBeTruthy();
    }
    expect(api.runCheckOutput).toHaveBeenCalledTimes(4);
    expect(api.runOperator).not.toHaveBeenCalled();
  } finally {
    await i18n.changeLanguage('en');
  }
});

it('P9-48/P9-51: first live group read failure on a receipt offers a focusable retry of the same group', async () => {
  vi.stubGlobal('TextDecoder', TextDecoder);
  const a = groupView().attempts[0]!;
  const read = vi.fn(async () => groupView({ attempts: [a, { ...a, seq: 2 }] }));
  let fail!: () => void;
  read.mockImplementationOnce(
    () =>
      new Promise<never>((_resolve, reject) => {
        fail = () => reject(panel('not_found', 'group read failed', 'runs.unknown'));
      }),
  );
  const disconnect = connectGroupTopic(new ServerTopics(read));
  const api = fakeApi({
    runObservations: vi.fn(async () => observations(managed())),
    runCheckOutput: vi.fn(async ({ stream, offset }) => ({
      logRef: 'saved',
      stream,
      offset,
      nextOffset: offset + 5,
      eof: true,
      base64: btoa('saved'),
      complete: true,
      losses: [],
    })),
  });
  try {
    const input = props(api, {
      row: groupRow({ status: 'merged' }),
      openAttempt: 1,
      receipt: 'r1',
      tab: 'artifacts',
      onTab: vi.fn(),
    });
    render(<GroupScreen {...input} />);
    expect(screen.getByRole('status', { name: 'Loading the group' })).toBeTruthy();
    await act(async () => fail());
    expect(input.onError).toHaveBeenCalledWith('group read failed');
    expect(read).toHaveBeenCalledTimes(1);
    expect(api.runCheckOutput).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('Could not load group');
    expect(screen.queryByRole('status', { name: 'Loading the group' })).toBeNull();
    for (const [lang, locale] of [
      ['es', es],
      ['ru', ru],
      ['zh', zh],
    ] as const) {
      await act(async () => {
        await i18n.changeLanguage(lang);
      });
      expect(screen.getByRole('alert').textContent).toBe(locale.runs.group.readError);
      expect(screen.getByRole('button', { name: locale.runs.group.retryRead })).toBeTruthy();
    }
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    const retry = screen.getByRole<HTMLButtonElement>('button', { name: 'Retry loading group' });
    expect(retry.type).toBe('button');
    expect(retry.tabIndex).toBe(0);
    retry.focus();
    expect(document.activeElement).toBe(retry);
    // jsdom does not synthesize the native button click from a keyboard event.
    fireEvent.click(retry, { detail: 0 });
    const output = await screen.findByRole('region', { name: 'Saved check output' });
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[1]).toEqual(read.mock.calls[0]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(
      within(output).getByRole('heading', { name: 'parser · attempt #1' }),
    );
    expect(
      within(output).getByRole('link', { name: 'Back to attempt #1' }).getAttribute('href'),
    ).toBe('#runs/run1/login/code?attempt=1');
    expect(vi.mocked(api.runCheckOutput).mock.calls.map(([query]) => query)).toEqual(
      ['stdout', 'stderr'].map((stream) =>
        expect.objectContaining({
          runId: 'run1',
          group: 'login',
          step: 'code',
          attempt: 1,
          receiptId: 'r1',
          stream,
          offset: 0,
        }),
      ),
    );
    expect(api.runOperator).not.toHaveBeenCalled();
    expect(api.cancel).not.toHaveBeenCalled();
  } finally {
    disconnect();
    await i18n.changeLanguage('en');
  }
});

it.each([
  { route: 'legacy', failAgain: false },
  { route: 'operator', failAgain: false },
  { route: 'legacy', failAgain: true },
  { route: 'operator', failAgain: true },
] as const)(
  'P9-51: cached $route group, retry fails again=$failAgain, equal recovery needs new intent',
  async ({ route, failAgain }) => {
    const review = route === 'legacy';
    const sample = groupView({
      cancelRoute: route,
      managedCancelStep: review ? undefined : 'code',
    });
    const error = panel('not_found', 'group read failed', 'runs.unknown');
    const read = vi
      .fn<ReadTopic>(async () => structuredClone(sample))
      .mockResolvedValueOnce(sample)
      .mockRejectedValueOnce(error);
    if (failAgain) read.mockRejectedValueOnce(error);
    let now = 0;
    const server = new ServerTopics(read, () => now);
    const disconnect = connectGroupTopic(server);
    const api = fakeApi({
      runObservations: vi.fn(async () => observations(managed({ actions: ['cancel'] }))),
    });
    const cancel = () =>
      review
        ? legacyCancel()
        : screen.queryByRole<HTMLButtonElement>('button', {
            name: en.managedRun.action.cancel,
            hidden: true,
          });
    const confirm = review ? legacyConfirm : managedConfirm;
    try {
      const input = props(api, review ? { openStep: null, row: groupRow({ step: 'review' }) } : {});
      render(<GroupScreen {...input} />);
      await waitFor(() => expect(cancel()?.disabled).toBe(false));
      expect(screen.queryByRole('button', { name: en.runs.group.retryRead })).toBeNull();
      fireEvent.click(cancel()!);
      const obsolete = confirm();
      now += 60_000;
      await act(async () => server.signal({ event: 'run', runId: 'run1' }));
      expect(input.onError).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledTimes(2);
      expect(cancel()?.disabled ?? true).toBe(true);
      expect(screen.queryByRole('tab', { name: en.runs.group.task, hidden: true })).not.toBeNull();
      expect(
        screen.queryByRole('button', { name: en.runs.group.retryRead, hidden: true }),
      ).not.toBeNull();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      const retry = async () => {
        const button = screen.getByRole<HTMLButtonElement>('button', {
          name: en.runs.group.retryRead,
        });
        expect(button.type).toBe('button');
        expect(button.tabIndex).toBe(0);
        button.focus();
        expect(document.activeElement).toBe(button);
        await act(async () => fireEvent.click(button, { detail: 0 }));
      };
      await retry();
      if (failAgain) {
        expect(input.onError).toHaveBeenCalledTimes(2);
        expect(screen.getByText(en.runs.group.readError)).toBeTruthy();
        expect(cancel()?.disabled ?? true).toBe(true);
        await retry();
      }
      await waitFor(() => expect(cancel()?.disabled).toBe(false));
      expect(screen.queryByText(en.runs.group.readError)).toBeNull();
      expect(read.mock.calls).toEqual(
        Array.from({ length: failAgain ? 4 : 3 }, () => [
          { kind: 'group', runId: 'run1', group: 'login' },
          'operator',
        ]),
      );
      await act(async () => fireEvent.click(obsolete));
      expect(api.cancel).not.toHaveBeenCalled();
      expect(api.runOperator).not.toHaveBeenCalled();
      fireEvent.click(cancel()!);
      await act(async () => fireEvent.click(confirm()));
      if (review) expect(api.cancel).toHaveBeenCalledExactlyOnceWith('run1', 'login');
      else
        expect(api.runOperator).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            runId: 'run1',
            group: 'login',
            step: 'code',
            action: 'cancel',
            expectedRevision: 14,
          }),
        );
    } finally {
      disconnect();
    }
  },
);

it('anchors browser Back at the receipt’s exact attempt before opening saved output', async () => {
  const api = fakeApi({ runObservations: vi.fn(async () => observations(managed())) });
  render(<GroupScreen {...props(api)} />);
  const link = await screen.findByRole('link', { name: 'Open output for parser (attempt #1)' });
  expect(link.getAttribute('href')).toBe(
    '#runs/run1/login/code?tab=artifacts&attempt=1&receipt=r1',
  );
  const replace = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
  try {
    fireEvent.click(link, { ctrlKey: true });
    expect(replace).not.toHaveBeenCalled();
    fireEvent.click(link);
    expect(replace).toHaveBeenCalledWith(
      window.history.state,
      '',
      '#runs/run1/login/code?attempt=1',
    );
  } finally {
    replace.mockRestore();
  }
});

it('does not read output for a receipt paired with the wrong attempt', async () => {
  const a = groupView().attempts[0]!;
  const api = fakeApi({
    group: vi.fn(async () => groupView({ attempts: [a, { ...a, seq: 2 }] })),
    runObservations: vi.fn(async () => observations(managed(), 'login', 2)),
  });
  render(
    <GroupScreen
      {...props(api, { openAttempt: 2, receipt: 'r1', tab: 'artifacts', onTab: vi.fn() })}
    />,
  );
  expect(
    await screen.findByText('No evidence matches this run, group, step and attempt.'),
  ).toBeTruthy();
  expect(api.runCheckOutput).not.toHaveBeenCalled();
  expect(api.runOperator).not.toHaveBeenCalled();
});

it('disables pending/reconnecting controls, reads a confirmed new revision, and never replays a failed write', async () => {
  const write =
    Promise.withResolvers<Awaited<ReturnType<GroupScreenProps['api']['runOperator']>>>();
  const after = Promise.withResolvers<ObservationsView>();
  const runObservations = vi
    .fn()
    .mockResolvedValueOnce(observations(managed()))
    .mockReturnValue(after.promise);
  const api = fakeApi({ runObservations, runOperator: vi.fn(() => write.promise) });
  const input = props(api);
  const { rerender } = render(<GroupScreen {...input} />);
  const pause = await screen.findByRole<HTMLButtonElement>('button', { name: 'Pause' });
  fireEvent.click(pause);
  fireEvent.click(pause);
  expect(api.runOperator).toHaveBeenCalledTimes(1);
  expect(api.runOperator).toHaveBeenCalledWith(
    expect.objectContaining({
      expectedRevision: 14,
      key: expect.any(String),
      action: 'pause',
      step: 'code',
    }),
  );
  expect(pause.disabled).toBe(true);
  rerender(<GroupScreen {...input} connection="reconnecting" />);
  await act(async () => write.reject(new ApiError(502, 'lost reply')));
  expect(pause.disabled).toBe(true);
  expect(screen.getByRole('alert').textContent).toMatch(/Command not confirmed/);
  rerender(<GroupScreen {...input} connection="live" />);
  expect(pause.disabled).toBe(true);
  await act(async () =>
    after.resolve(observations(managed({ revision: 15, actions: ['continue'] }))),
  );
  expect(
    (await screen.findByRole<HTMLButtonElement>('button', { name: 'Continue' })).disabled,
  ).toBe(false);
  expect(api.runOperator).toHaveBeenCalledTimes(1);
});

it('rejects obsolete group responses and translates read errors without leaking details', async () => {
  const first = Promise.withResolvers<ObservationsView>();
  const second = Promise.withResolvers<ObservationsView>();
  const runObservations = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValue(second.promise);
  const api = fakeApi({
    group: vi.fn(async (_run, group) => groupView({ slug: group })),
    runObservations,
  });
  const { rerender } = render(<GroupScreen {...props(api, { openAttempt: 1 })} />);
  await waitFor(() => expect(runObservations).toHaveBeenCalledTimes(1));
  expect(screen.getByText('Reading managed implementation…')).toBeTruthy();
  rerender(<GroupScreen {...props(api, { row: groupRow({ slug: 'other' }), openAttempt: 1 })} />);
  await waitFor(() => expect(runObservations).toHaveBeenCalledTimes(2));
  await act(async () => second.reject(new ApiError(403, 'private internal record')));
  await act(async () => first.resolve(observations(managed())));
  expect(screen.getByText('You do not have permission for this request.')).toBeTruthy();
  expect(screen.queryByText('private internal record')).toBeNull();
  expect(screen.queryByRole('region', { name: 'Managed implementation' })).toBeNull();
});

it('ships the same accessible text keys in all four languages', () => {
  for (const locale of [es, ru, zh]) {
    expect(Object.keys(locale.managedRun).sort()).toEqual(Object.keys(en.managedRun).sort());
    expect(Object.keys(locale.managedRun.action).sort()).toEqual(
      Object.keys(en.managedRun.action).sort(),
    );
    expect(Object.keys(locale.managedRun.liveDiff).sort()).toEqual(
      Object.keys(en.managedRun.liveDiff).sort(),
    );
  }
});

it.each([
  ['en', en],
  ['es', es],
  ['ru', ru],
  ['zh', zh],
] as const)(
  'P9-17/P9-31: localizes system exit barriers and failure labels in %s but not diagnostic text',
  async (language, locale) => {
    await i18n.changeLanguage(language);
    const literal = 'awaiting-writer-exit';
    const read = vi
      .fn()
      .mockResolvedValueOnce(
        observations(
          managed({
            liveDiff,
            reason: 'English fallback',
            reasonCode: literal,
            previousFailure: { seq: 1, reason: 'Attempt limit reached' },
          }),
        ),
      )
      .mockResolvedValueOnce(
        observations(
          managed({ liveDiff, reason: 'English fallback', reasonCode: 'awaiting-runtime-exit' }),
        ),
      )
      .mockResolvedValueOnce(observations(managed({ reason: literal, liveDiff })))
      .mockResolvedValue(
        observations(
          managed({
            status: 'needs_human',
            reason:
              'Implementation continuation stopped: exit code 7. Budget is not reset by retry.',
            previousFailure: { seq: 7, reason: 'exit code 7' },
          }),
        ),
      );
    try {
      const api = fakeApi({ runObservations: read });
      const input = props(api);
      render(<GroupScreen {...input} />);
      const findCause = async (text: string) => {
        const panel = await screen.findByRole('region', { name: locale.managedRun.title });
        return within(panel).findByText(text);
      };
      expect(
        await findCause(locale.runs.implementationContinuation.reasons.waiting_for_writer_exit),
      ).toBeTruthy();
      const previous = (seq: number) =>
        `${locale.managedRun.previousFailure} (${locale.managedRun.seq.replace('{{seq}}', String(seq))}):`;
      expect(screen.getByText(previous(1)).parentElement?.textContent).toBe(
        `${previous(1)} Attempt limit reached`,
      );
      fireEvent.click(screen.getByRole('button', { name: locale.managedRun.liveDiff.refresh }));
      expect(
        await findCause(locale.runs.implementationContinuation.reasons.waiting_for_runtime_exit),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: locale.managedRun.liveDiff.refresh }));
      expect(await findCause(literal)).toBeTruthy();
      expect(screen.queryByText('English fallback')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: locale.managedRun.liveDiff.refresh }));
      expect(
        await findCause(
          'Implementation continuation stopped: exit code 7. Budget is not reset by retry.',
        ),
      ).toBeTruthy();
      expect(screen.getByText(previous(7)).parentElement?.textContent).toBe(
        `${previous(7)} exit code 7`,
      );
    } finally {
      cleanup();
      await i18n.changeLanguage('en');
    }
  },
);
