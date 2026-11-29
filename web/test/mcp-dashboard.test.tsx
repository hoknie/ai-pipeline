// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dashboardHtml } from '../../src/presentation/mcp/dashboard/html.ts';
import { groupRow, queueOf, runView } from './fixtures.ts';

const snapshot = () => ({
  kind: 'aip-dashboard',
  repo: '/repo',
  updatedAt: 1000,
  queue: queueOf({ repository: '/repo', status: 'stopped' }),
  runs: [
    runView({
      id: 'r1',
      finished: false,
      queueItem: null,
      title: '<img src=x onerror=alert(1)>',
      groups: [groupRow({ status: 'failed' })],
    }),
  ],
});
let parent: { postMessage: ReturnType<typeof vi.fn> };

function message(data: object, source: unknown = parent) {
  window.dispatchEvent(
    new MessageEvent('message', { data: { jsonrpc: '2.0', ...data }, source: source as Window }),
  );
}

function mount() {
  const parsed = new DOMParser().parseFromString(dashboardHtml, 'text/html');
  const script = parsed.querySelector('script')!.textContent!;
  parsed.querySelector('script')!.remove();
  document.body.innerHTML = parsed.body.innerHTML;
  parent = {
    postMessage: vi.fn((request: { id?: string; method?: string }) => {
      if (request.method === 'ui/initialize')
        queueMicrotask(() =>
          message({ id: request.id, result: { hostContext: { theme: 'dark' } } }),
        );
    }),
  };
  vi.stubGlobal('parent', parent);
  new Function(script)();
}

afterEach(() => {
  message({ id: 'teardown', method: 'ui/resource-teardown', params: {} });
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('MCP Apps dashboard iframe', () => {
  it('handshakes, accepts a snapshot only from its parent and renders untrusted titles as text', async () => {
    mount();
    await vi.waitFor(() =>
      expect(parent.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'ui/notifications/initialized' }),
        '*',
      ),
    );
    message(
      { method: 'ui/notifications/tool-result', params: { structuredContent: snapshot() } },
      {},
    );
    expect(document.querySelectorAll('.card')).toHaveLength(0);
    message({ method: 'ui/notifications/tool-result', params: { structuredContent: snapshot() } });
    expect(document.querySelectorAll('.card')).toHaveLength(2);
    expect(document.querySelector('img')).toBeNull();
    expect(document.body.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(document.documentElement.style.colorScheme).toBe('dark');
  });

  it('forwards a pause once, disables buttons while pending and refreshes after success', async () => {
    mount();
    await vi.waitFor(() =>
      expect(document.querySelector<HTMLButtonElement>('#refresh')!.disabled).toBe(false),
    );
    message({ method: 'ui/notifications/tool-result', params: { structuredContent: snapshot() } });
    const pause = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Пауза')!;
    pause.click();
    pause.click();
    const calls = parent.postMessage.mock.calls
      .map(([call]) => call)
      .filter((call) => call.method === 'tools/call');
    expect(calls).toHaveLength(1);
    expect(calls[0].params).toEqual({ name: 'swarm_run_pause', arguments: { run_id: 'r1' } });
    expect(pause.disabled).toBe(true);
    message({ id: calls[0].id, result: { content: [] } });
    await vi.waitFor(() =>
      expect(parent.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'tools/call',
          params: { name: 'swarm_dashboard', arguments: { repo: '/repo' } },
        }),
        '*',
      ),
    );
    const refresh = parent.postMessage.mock.calls
      .map(([call]) => call)
      .find((call) => call.params?.name === 'swarm_dashboard');
    message({ id: refresh.id, result: { structuredContent: snapshot() } });
    await vi.waitFor(() =>
      expect(document.querySelector<HTMLButtonElement>('#refresh')!.disabled).toBe(false),
    );
  });

  it('shows a rejected action and allows another attempt without claiming success', async () => {
    mount();
    await vi.waitFor(() =>
      expect(document.querySelector<HTMLButtonElement>('#refresh')!.disabled).toBe(false),
    );
    message({ method: 'ui/notifications/tool-result', params: { structuredContent: snapshot() } });
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Повторить')!.click();
    const request = parent.postMessage.mock.calls
      .map(([call]) => call)
      .find((call) => call.method === 'tools/call');
    message({
      id: request.id,
      result: { isError: true, content: [{ type: 'text', text: 'Step is running' }] },
    });
    await vi.waitFor(() =>
      expect(document.querySelector('#error')!.textContent).toBe('Step is running'),
    );
    expect(document.querySelector<HTMLButtonElement>('#refresh')!.disabled).toBe(false);
  });
});
