import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { improvementConfirmationRoute } from '../../../src/presentation/web/routes/improvements/decisions.ts';
import { requestContext } from '../../../src/presentation/web/auth/context.ts';
import type { RouteKit } from '../../../src/presentation/web/routes/types.ts';
import { decisionBrowserCookie } from '../../../src/presentation/web/routes/improvements/browser-session.ts';
import { servePage } from '../../../src/presentation/web/pages.ts';

function request(headers: Record<string, string | undefined>) {
  return {
    headers: { 'content-type': 'application/json', ...headers },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from('{"confirmationId":"c"}');
    },
  } as unknown as IncomingMessage;
}
const binding = {
  action: 'accept',
  repository: '/repo',
  proposalId: 'p',
  expectedRevision: 1,
  previewDigest: 'digest',
  requestId: 'r',
};
const attestation = { sessionId: 'browser-session', expiresAt: 1000, signature: 'a'.repeat(64) };
const response = () => ({ writeHead: vi.fn(), end: vi.fn() }) as unknown as ServerResponse;
function setup(server = true) {
  const confirm = vi.fn(async () => attestation);
  const call = vi.fn(async (method) =>
    method === 'improvement_decision_pending'
      ? { request: binding, preview: { pipeline: 'feature' }, expiresAt: Date.now() + 300_000 }
      : { id: 'receipt' },
  );
  const kit = {
    call,
    options: {
      decisionAuthority: { confirm },
      ...(server ? { server: { publicUrl: 'https://panel.example.com' } } : {}),
    },
  } as unknown as RouteKit;
  const invoke = (headers: Record<string, string | undefined> = {}) =>
    requestContext.run({ actor: 'operator' }, () =>
      improvementConfirmationRoute(kit).handle({
        incoming: request(headers),
        response: response(),
        url: new URL('https://panel.example.com'),
        match: [] as unknown as RegExpExecArray,
        verb: 'POST',
      }),
    );
  return { kit, confirm, call, invoke };
}

describe('independent native confirmation adapter', () => {
  it('returns a completed receipt without a new page cookie or independent presence', async () => {
    const box = setup(false);
    box.call.mockImplementation(async () => ({
      request: binding,
      preview: { pipeline: 'feature' },
      expiresAt: Date.now() + 1000,
      receipt: { id: 'saved' },
    }));
    await box.invoke();
    expect(box.call).toHaveBeenCalledOnce();
    expect(box.call).toHaveBeenCalledWith('improvement_decision_pending', { confirmationId: 'c' });
    expect(box.confirm).not.toHaveBeenCalled();
  });
  it('requires independent exact-digest presence even with a valid session and spoofed browser headers', async () => {
    const box = setup();
    box.confirm.mockRejectedValueOnce(new Error('native presence denied'));
    const headers = {
      origin: 'https://panel.example.com',
      cookie: 'aip_session=browser-session',
      'sec-fetch-site': 'same-origin',
    };
    await expect(box.invoke(headers)).rejects.toThrow('native presence denied');
    expect(box.call).not.toHaveBeenCalledWith('improvement_decision_confirm', expect.anything());
    await box.invoke(headers);
    expect(box.confirm).toHaveBeenLastCalledWith(
      binding,
      'browser-session',
      expect.any(Number),
      'feature',
    );
    expect(box.call).toHaveBeenLastCalledWith('improvement_decision_confirm', {
      confirmationId: 'c',
      session: 'browser-session',
      localProof: attestation,
    });
  });
  it.each([
    {},
    { origin: 'https://evil.example.com', cookie: 'aip_session=browser-session' },
    { origin: 'https://panel.example.com', authorization: 'Bearer agent-token' },
    {
      origin: 'https://panel.example.com',
      cookie: 'aip_session=browser-session',
      authorization: 'Bearer agent-token',
    },
  ])('does not upgrade token requests (%j)', async (headers) => {
    const box = setup();
    await expect(box.invoke(headers)).rejects.toThrow('signed-in panel');
    expect(box.confirm).not.toHaveBeenCalled();
  });
  it('also requires independent presence after the local page cookie', async () => {
    const box = setup(false);
    const cookie = decisionBrowserCookie(box.kit, undefined).split(';')[0]!;
    const headers = { host: '127.0.0.1:1234', origin: 'http://127.0.0.1:1234', cookie };
    await expect(box.invoke({ ...headers, authorization: 'Bearer agent-token' })).rejects.toThrow(
      'browser',
    );
    box.confirm.mockRejectedValueOnce(new Error('native presence denied'));
    await expect(box.invoke(headers)).rejects.toThrow('native presence denied');
    expect(box.call).not.toHaveBeenCalledWith('improvement_decision_confirm', expect.anything());
    await box.invoke(headers);
    expect(box.confirm).toHaveBeenCalledWith(
      binding,
      expect.any(String),
      expect.any(Number),
      'feature',
    );
  });
});

describe('panel session lifecycle', () => {
  it('does not issue cookies before page authentication', () => {
    const issue = vi.fn(() => 'cookie');
    expect(() =>
      servePage(response(), '/absent-assets', 'required-token', undefined, undefined, issue),
    ).toThrow();
    expect(issue).not.toHaveBeenCalled();
    servePage(response(), '/absent-assets', 'required-token', 'required-token', undefined, issue);
    expect(issue).toHaveBeenCalledOnce();
  });
  it('rejects excess sessions without invalidating existing panel cookies', () => {
    const { kit } = setup(false);
    const cookie = decisionBrowserCookie(kit, undefined).split(';')[0]!;
    for (let i = 1; i < 1000; i++) decisionBrowserCookie(kit, undefined);
    expect(() => decisionBrowserCookie(kit, undefined)).toThrow('Too many');
    expect(decisionBrowserCookie(kit, cookie)).toContain(cookie);
  });
});
