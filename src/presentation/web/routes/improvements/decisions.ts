import {
  improvementDecisionPreviewSchema,
  improvementDecisionHistorySchema,
  improvementDecisionRequestSchema,
  improvementDecisionPendingSchema,
  type ImprovementDecisionConfirmation,
} from '../../../ipc/contract/index.ts';
import { requestContext } from '../../auth/context.ts';
import { bearerToken, sessionCookie } from '../../auth/session.ts';
import { panel } from '../../errors.ts';
import { json, parseBody, readJson } from '../../http.ts';
import type { RawRoute, Route, RouteKit } from '../types.ts';
import { localBrowserSession } from './browser-session.ts';

export function improvementDecisionRoutes({ call }: RouteKit): Route[] {
  return [
    {
      method: 'POST',
      pattern: /^\/api\/improvements\/decisions\/preview$/,
      handle: (_match, body) =>
        call('improvement_decision_preview', parseBody(improvementDecisionPreviewSchema, body)),
    },
    {
      method: 'POST',
      pattern: /^\/api\/improvements\/decisions\/history$/,
      handle: (_match, body) =>
        call('improvement_decision_history', parseBody(improvementDecisionHistorySchema, body)),
    },
    {
      method: 'POST',
      pattern: /^\/api\/improvements\/decisions\/request$/,
      handle: (_match, body) =>
        call('improvement_decision_request', parseBody(improvementDecisionRequestSchema, body)),
    },
    {
      method: 'GET',
      pattern: /^\/api\/improvements\/decisions\/pending$/,
      handle: (_match, _body, _repository, query) =>
        call(
          'improvement_decision_pending',
          parseBody(improvementDecisionPendingSchema, Object.fromEntries(query)),
        ),
    },
  ];
}

/** Not routed through /api/ipc: only a same-origin browser session can submit this form. */
export function improvementConfirmationRoute(kit: RouteKit): RawRoute {
  return {
    pattern: /^\/api\/improvements\/decisions\/confirm$/,
    handle: async ({ incoming, response, verb }) => {
      if (verb !== 'POST') throw panel('method_not_allowed', 'method not allowed');
      const session = sessionCookie(incoming.headers.cookie);
      const origin = incoming.headers.origin;
      if (
        kit.options.server &&
        (!session ||
          bearerToken(incoming.headers.authorization) ||
          !requestContext.getStore()?.actor ||
          origin !== new URL(kit.options.server.publicUrl).origin)
      ) {
        throw panel(
          'forbidden',
          'Confirm in the signed-in panel session; tokens cannot approve decisions',
        );
      }
      const body = parseBody(improvementDecisionPendingSchema, await readJson(incoming));
      const pending = (await kit.call(
        'improvement_decision_pending',
        body,
      )) as ImprovementDecisionConfirmation;
      if (pending.receipt) {
        json(response, 200, pending.receipt);
        return;
      }
      if (!kit.options.decisionAuthority)
        throw panel(
          'forbidden',
          'This standalone panel cannot confirm decisions. Open the daemon-hosted panel with aip web start, then reopen the confirmation path there.',
        );
      const sessionId = kit.options.server ? session! : localBrowserSession(kit, incoming);
      if (pending.staleReason && pending.request.action === 'accept')
        throw panel('conflict', pending.staleReason);
      // Neither a cookie nor spoofable browser headers authorize signing. The private authority
      // invokes the independent native user-presence port for this exact operation/digest.
      const localProof = await kit.options.decisionAuthority.confirm(
        pending.request,
        sessionId,
        Math.min(pending.expiresAt, Date.now() + 180_000),
        pending.preview.pipeline,
      );
      json(
        response,
        200,
        await kit.call('improvement_decision_confirm', {
          ...body,
          localProof,
          ...(kit.options.server ? { session: session! } : {}),
        }),
      );
    },
  };
}
