// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import type { Api } from '../src/shared/api/api.ts';
import { DeliveryFields } from '../src/features/queue/form/DeliveryFields.tsx';
import { emptyDraft, fieldsOf, type QueueDraft } from '../src/features/queue/draft.ts';
import { useBranchValidation } from '../src/features/queue/form/branch/useBranchValidation.ts';
import { QueueForm } from '../src/features/queue/QueueForm.tsx';
import type { QueueFields } from '../src/shared/api/types.ts';
import { fakeApi } from './fixtures.ts';
import { act, choose, cleanup, fireEvent, render, screen, waitFor } from './render.tsx';

afterEach(cleanup);

function Form({ api, initial = null }: { api: Api; initial?: QueueDraft['deliveryBranch'] }) {
  const [draft, setDraft] = useState<QueueDraft>({
    ...emptyDraft('feature'),
    autoDeliver: true,
    deliveryMode: 'commit',
    deliveryBranch: initial,
  });
  const validation = useBranchValidation(api, ['/a'], draft.deliveryBranch);
  return (
    <>
      <DeliveryFields
        state={{
          idPrefix: 'new',
          effective: draft,
          locked: false,
          change: (patch) => setDraft((old) => ({ ...old, ...patch })),
        }}
        api={api}
        repository="/a"
        autoDeliverDefault={true}
        deliveryModeDefault="commit"
        branchValidation={validation}
      />
      <output data-testid="fields">{JSON.stringify(fieldsOf(draft))}</output>
    </>
  );
}

function apiOf(names: string[]) {
  const branches = vi.fn(async (query: string) => names.filter((name) => name.includes(query)));
  return { forRepository: () => ({ branches }) } as unknown as Api;
}

function TaskForm({
  api,
  onSubmit,
  editing = false,
}: {
  api: Api;
  onSubmit: (fields: QueueFields) => Promise<void>;
  editing?: boolean;
}) {
  const [draft, setDraft] = useState<QueueDraft>({
    ...emptyDraft('feature'),
    title: 'Original',
    task: 'Work',
    autoDeliver: true,
    deliveryMode: 'commit',
    deliveryBranch: null,
  });
  return (
    <QueueForm
      idPrefix={editing ? 'edit-q1' : 'new'}
      draft={draft}
      pipelines={null}
      repository="/a"
      api={api}
      autoDeliverDefault={true}
      deliveryModeDefault="commit"
      onDraft={setDraft}
      onSubmit={onSubmit}
      submitLabel={editing ? 'Save' : 'Add'}
    />
  );
}

describe('target branch select', () => {
  it('preserves automatic delivery when editing only the title', async () => {
    const branches = vi.fn(async () => ['main']);
    const onSubmit = vi.fn(async (_fields: QueueFields) => {});
    render(<TaskForm editing api={fakeApi({ branches })} onSubmit={onSubmit} />);
    await waitFor(() => expect(branches).toHaveBeenCalledWith(''));
    await act(async () => {});
    expect(screen.getByLabelText('Target branch').textContent).toBe('Create a branch on delivery');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ title: 'Renamed' });
    expect(onSubmit.mock.calls[0]![0]).not.toHaveProperty('deliveryBranch');
  });

  it('blocks submit and its shortcut until the new-task default resolves', async () => {
    let resolve!: (names: string[]) => void;
    const branches = vi.fn((query: string) =>
      query === ''
        ? new Promise<string[]>((done) => {
            resolve = done;
          })
        : Promise.resolve(['main']),
    );
    const onSubmit = vi.fn(async (_fields: QueueFields) => {});
    render(<TaskForm api={fakeApi({ branches })} onSubmit={onSubmit} />);
    const button = screen.getByRole('button', { name: 'Add' });
    expect(button.hasAttribute('disabled')).toBe(true);
    fireEvent.click(button);
    fireEvent.submit(button.closest('form')!);
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter', ctrlKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => resolve(['main']));
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0]![0].deliveryBranch).toEqual({
      name: 'main',
      strategy: 'existing',
    });
  });

  it('resolves the default again after switching away from commit delivery', async () => {
    let resolve!: (names: string[]) => void;
    const branches = vi.fn((query: string) =>
      query === ''
        ? new Promise<string[]>((done) => {
            resolve = done;
          })
        : Promise.resolve(['main']),
    );
    const onSubmit = vi.fn(async (_fields: QueueFields) => {});
    render(<TaskForm api={fakeApi({ branches })} onSubmit={onSubmit} />);
    await act(async () => resolve(['main']));
    const button = screen.getByRole('button', { name: 'Add' });
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
    choose(screen.getByLabelText('Delivery mode'), 'In the working tree');
    choose(screen.getByLabelText('Delivery mode'), 'Commit');
    expect(branches.mock.calls.filter(([query]) => query === '')).toHaveLength(2);
    expect(button.hasAttribute('disabled')).toBe(true);
    fireEvent.click(button);
    fireEvent.submit(button.closest('form')!);
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter', ctrlKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => resolve(['main']));
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0]![0].deliveryBranch).toEqual({
      name: 'main',
      strategy: 'existing',
    });
  });

  it('preserves an automatic choice when resetting to the same project delivery mode', async () => {
    const onSubmit = vi.fn(async (_fields: QueueFields) => {});
    render(<TaskForm api={fakeApi({ branches: async () => ['main'] })} onSubmit={onSubmit} />);
    await waitFor(() => expect(screen.getByLabelText('Target branch').textContent).toBe('main'));
    choose(screen.getByLabelText('Delivery mode'), 'In the working tree');
    choose(screen.getByLabelText('Delivery mode'), 'Commit');
    await waitFor(() => expect(screen.getByLabelText('Target branch').textContent).toBe('main'));
    choose(screen.getByLabelText('Target branch'), 'Create a branch on delivery');
    fireEvent.click(screen.getByRole('button', { name: 'mode as in the settings' }));
    expect(screen.getByLabelText('Delivery mode').textContent).toBe('Commit');
    expect(screen.getByLabelText('Target branch').textContent).toBe('Create a branch on delivery');
    const button = screen.getByRole('button', { name: 'Add' });
    expect(button.hasAttribute('disabled')).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0]![0]).not.toHaveProperty('deliveryBranch');
  });

  it.each([
    [['feature/x', 'master', 'main'], 'main'],
    [['feature/x', 'master'], 'master'],
    [['feature/x'], 'Create a branch on delivery'],
    [[], 'Create a branch on delivery'],
  ])('chooses the default from %j', async (names, expected) => {
    render(<Form api={apiOf(names as string[])} />);
    await waitFor(() => expect(screen.getByLabelText('Target branch').textContent).toBe(expected));
    if (expected === 'main' || expected === 'master') {
      expect(JSON.parse(screen.getByTestId('fields').textContent!).deliveryBranch).toEqual({
        name: expected,
        strategy: 'existing',
      });
    }
  });

  it('allows an explicit automatic choice while the catalog is pending', async () => {
    let resolve!: (names: string[]) => void;
    const branches = vi.fn(
      () =>
        new Promise<string[]>((done) => {
          resolve = done;
        }),
    );
    const onSubmit = vi.fn(async (_fields: QueueFields) => {});
    render(<TaskForm api={fakeApi({ branches })} onSubmit={onSubmit} />);
    const button = screen.getByRole('button', { name: 'Add' });
    expect(button.hasAttribute('disabled')).toBe(true);
    choose(screen.getByLabelText('Target branch'), 'Create a branch on delivery');
    expect(button.hasAttribute('disabled')).toBe(false);
    await act(async () => resolve(['main']));
    fireEvent.click(button);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0]![0]).not.toHaveProperty('deliveryBranch');
  });

  it('keeps the explicit automatic option instead of reapplying main', async () => {
    render(<Form api={apiOf(['main', 'feature/x'])} />);
    await waitFor(() => expect(screen.getByLabelText('Target branch').textContent).toBe('main'));
    choose(screen.getByLabelText('Target branch'), 'Create a branch on delivery');
    expect(screen.getByLabelText('Target branch').textContent).toBe('Create a branch on delivery');
    expect(JSON.parse(screen.getByTestId('fields').textContent!)).not.toHaveProperty(
      'deliveryBranch',
    );
    choose(screen.getByLabelText('Target branch'), 'feature/x');
    expect(JSON.parse(screen.getByTestId('fields').textContent!).deliveryBranch).toEqual({
      name: 'feature/x',
      strategy: 'existing',
    });
  });

  it('does not overwrite an explicit choice made before the catalog arrives', async () => {
    let resolve!: (names: string[]) => void;
    const api = {
      forRepository: () => ({
        branches: () =>
          new Promise<string[]>((done) => {
            resolve = done;
          }),
      }),
    } as unknown as Api;
    render(<Form api={api} />);
    choose(screen.getByLabelText('Target branch'), 'Create a new branch…');
    await act(async () => resolve(['main']));
    expect(screen.getByLabelText('New branch name')).toBeTruthy();
  });

  it.each(['existing', 'create'] as const)('preserves a saved %s choice', async (strategy) => {
    render(<Form api={apiOf(['main', 'feature/x'])} initial={{ name: 'feature/x', strategy }} />);
    await act(async () => {});
    expect(JSON.parse(screen.getByTestId('fields').textContent!).deliveryBranch).toEqual({
      name: 'feature/x',
      strategy,
    });
    expect(screen.getByLabelText('Target branch').textContent).toBe(
      strategy === 'existing' ? 'feature/x' : 'Create a new branch…',
    );
  });

  it('keeps a conflicting new name for correction and allows switching back to existing', async () => {
    render(<Form api={apiOf(['main'])} />);
    await waitFor(() => expect(screen.getByLabelText('Target branch').textContent).toBe('main'));
    choose(screen.getByLabelText('Target branch'), 'Create a new branch…');
    fireEvent.change(screen.getByLabelText('New branch name'), { target: { value: 'main' } });
    expect(await screen.findByText(/The branch is invalid or unavailable/)).toBeTruthy();
    expect((screen.getByLabelText('New branch name') as HTMLInputElement).value).toBe('main');
    choose(screen.getByLabelText('Target branch'), 'main');
    expect(screen.queryByLabelText('New branch name')).toBeNull();
  });
});
