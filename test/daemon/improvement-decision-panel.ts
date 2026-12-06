import { expect, vi } from 'vitest';
import { startWebServer } from '../../src/presentation/web/server.ts';
import type { createDecisionAuthorization } from '../../src/app/improvements/decisions/authorization.ts';
import type {
  DecisionReceipt,
  ImprovementDecisionRequest,
  ImprovementDecisionLocalProof,
} from '../../src/presentation/ipc/contract/index.ts';
import type { Harness } from './harness.ts';
import { confirmNativeDecision } from '../../src/platform/process/index.ts';

const completed = new WeakMap<
  Harness,
  { confirmationId: string; localProof: ImprovementDecisionLocalProof; presenceCount: number }
>();
function authority(h: Harness) {
  return (
    h.running.application.services.improvementDecisionContexts as ReturnType<
      typeof createDecisionAuthorization
    >
  ).localPanelAuthority;
}
async function post(url: string, confirmationId: string, cookie = '') {
  return fetch(`${url}api/improvements/decisions/confirm`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: new URL(url).origin, cookie },
    body: JSON.stringify({ confirmationId }),
  });
}

/** Real HTTP → Unix IPC → SQLite commit; only the delivery of the first receipt is lost. */
export async function confirmThroughPanel(
  h: Harness,
  command: ImprovementDecisionRequest,
  confirmationId: string,
  loseReply: () => void,
) {
  const confirm = vi.fn(authority(h).confirm);
  const presenceBefore = vi.mocked(confirmNativeDecision).mock.calls.length;
  const web = await startWebServer({
    socket: h.socket,
    auth: 'none',
    decisionAuthority: { confirm },
  });
  try {
    const page = await fetch(web.url);
    const cookie = page.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    loseReply();
    const lost = await post(web.url, confirmationId, cookie);
    expect(lost.status).toBe(502);
    const receipts = (await h.call('improvement_decision_history', {
      repository: command.repository,
      proposalId: 'proposalId' in command ? command.proposalId : '',
    })) as DecisionReceipt[];
    expect(receipts).toHaveLength(1);
    const retry = await post(web.url, confirmationId, cookie);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(receipts[0]);
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirmNativeDecision).toHaveBeenCalledTimes(presenceBefore + 1);
    const localProof = await confirm.mock.results[0]!.value;
    completed.set(h, { confirmationId, localProof, presenceCount: presenceBefore + 1 });
    expect(await h.call('improvement_decision_confirm', { confirmationId, localProof })).toEqual(
      receipts[0],
    );
    return receipts[0]!;
  } finally {
    await web.close();
  }
}

export async function replayPanelAfterRestart(h: Harness, receipt: DecisionReceipt) {
  const prior = completed.get(h)!;
  // The pending binding survives, but the old native HMAC key and page cookie do not.
  expect(
    await h.call('improvement_decision_confirm', {
      confirmationId: prior.confirmationId,
      localProof: prior.localProof,
    }),
  ).toEqual(receipt);
  const confirm = vi.fn(authority(h).confirm);
  const web = await startWebServer({
    socket: h.socket,
    auth: 'none',
    decisionAuthority: { confirm },
  });
  try {
    const response = await post(web.url, prior.confirmationId);
    expect(response.status).toBe(200);
    const value = await response.json();
    expect(value).toEqual(receipt);
    expect(JSON.stringify(value)).not.toContain('beforeSnapshot');
    expect(confirm).not.toHaveBeenCalled();
    expect(confirmNativeDecision).toHaveBeenCalledTimes(prior.presenceCount);
  } finally {
    await web.close();
  }
}
