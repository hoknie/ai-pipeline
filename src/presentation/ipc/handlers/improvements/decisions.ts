import { actorOf } from '../../../../feature/identity/types/index.ts';
import {
  appError,
  rejected,
  conflict,
  invalid,
  isAppError,
} from '../../../../platform/errors/index.ts';
import type { DecisionPreview } from '../../../../feature/improvements/types/index.ts';
import type {
  ImprovementDecisionRequest,
  DecisionReceipt,
  ImprovementDecisionLocalProof,
  ImprovementDecisionConfirmation,
} from '../../contract/index.ts';
import type { HandlerTable, IpcContext } from '../types.ts';
import { guard } from '../access/guard.ts';
import { pendingConfirmation, requestConfirmation } from './confirmations.ts';
import { decisionPreviewView, decisionReceiptView } from './decision-views.ts';
import { canonical } from '../../../../feature/improvements/types/index.ts';

function decisionContext(
  context: IpcContext,
  credential?: string,
  request?: ImprovementDecisionRequest,
  proof?: ImprovementDecisionLocalProof,
) {
  if (credential && request) {
    if (!proof)
      throw appError(
        'forbidden',
        'improvements.authorization',
        'Independent user presence is required',
      );
    return context.services.improvementDecisionContexts.confirmed(credential, request, proof);
  }
  return context.services.improvementDecisionContexts.read(context.actor);
}

/** Durable receipts are checked before any terminal-state preview validation. */
async function replayRequest(request: ImprovementDecisionRequest, context: IpcContext) {
  const decisions = service(context);
  const original =
    'decisionId' in request
      ? await decisions.show(
          { repository: request.repository, decisionId: request.decisionId },
          decisionContext(context),
        )
      : null;
  const history = await decisions.history(
    {
      repository: request.repository,
      proposalId: 'proposalId' in request ? request.proposalId : original!.proposalId,
    },
    decisionContext(context),
  );
  const registered = context.services.improvementDecisionContexts.confirmations?.requestFingerprint(
    request.requestId,
  );
  const fingerprint = canonical({
    action: request.action,
    proposalId: 'proposalId' in request ? request.proposalId : original!.proposalId,
    repository: request.repository,
    expectedRevision: request.expectedRevision,
    previewDigest: request.previewDigest,
    reason: 'reason' in request ? (request.reason ?? null) : null,
  });
  let currentRegistered = registered;
  if (registered !== undefined) {
    try {
      currentRegistered = canonical({ ...JSON.parse(registered), repository: request.repository });
    } catch {
      // An opaque/corrupt historical fingerprint is a conflict, not permission to reuse the ID.
    }
  }
  if (currentRegistered !== undefined && currentRegistered !== fingerprint)
    throw conflict('improvements.request', 'Request ID belongs to a different decision');
  const byRequest = history.find((entry) => entry.requestId === request.requestId);
  if (byRequest && !sameConsent(byRequest, request))
    throw conflict('improvements.request', 'Request ID belongs to a different decision');
  const receipt = byRequest ?? history.find((entry) => sameConsent(entry, request));
  if (
    !receipt &&
    history.some((entry) =>
      request.action === 'accept' || request.action === 'reject'
        ? entry.action === 'accept' || entry.action === 'reject'
        : entry.action === request.action,
    )
  )
    throw conflict('improvements.decision', 'Proposal already has a different decision');
  if (!receipt) return null;
  if (
    !context.services.access.can(context.actor, 'config.write', {
      repository: request.repository,
      pipeline: receipt.preview.pipeline,
    })
  )
    throw appError('forbidden', 'improvements.authorization', 'Decision access denied');
  context.services.improvementDecisionContexts.confirmations?.bindRequest(
    request.requestId,
    fingerprint,
    receipt.id,
  );
  return decisionReceiptView(receipt, context, request.repository);
}

function sameConsent(receipt: DecisionReceipt, request: ImprovementDecisionRequest) {
  return (
    receipt.action === request.action &&
    receipt.expectedRevision === request.expectedRevision &&
    receipt.previewDigest === request.previewDigest &&
    receipt.reason === ('reason' in request ? request.reason : undefined) &&
    receipt.decisionId === ('decisionId' in request ? request.decisionId : undefined)
  );
}

function assertBound(request: ImprovementDecisionRequest, preview: DecisionPreview) {
  if (
    preview.previewDigest !== request.previewDigest ||
    preview.expectedRevision !== request.expectedRevision
  )
    throw conflict(
      'improvements.preview',
      'Proposal preview is stale; accept requires a verified publication preview',
    );
  if (request.action === 'accept' && (preview.rejectionOnly || preview.staleReason))
    throw invalid(
      'improvements.publication_blocked',
      preview.staleReason ?? 'Accept requires a verified publication preview',
    );
}

function service(context: IpcContext) {
  const decisions = context.services.improvements.decisions;
  if (!decisions) throw rejected('Improvement decisions are unavailable');
  return decisions;
}

function requireWrite(repository: string, preview: DecisionPreview, context: IpcContext) {
  if (
    !context.services.access.can(context.actor, 'config.write', {
      repository,
      pipeline: preview.pipeline,
    })
  )
    throw appError('forbidden', 'improvements.authorization', 'Decision access denied');
}

async function requestPreview(request: ImprovementDecisionRequest, context: IpcContext) {
  const decisions = service(context);
  if (request.action === 'reject')
    return decisions.rejectionPreview(request, decisionContext(context));
  if (request.action === 'accept') return decisions.preview(request, decisionContext(context));
  // A control operation is bound to the original receipt, not to a new candidate preview.
  const receipt = await decisions.show(
    { repository: request.repository, decisionId: request.decisionId },
    decisionContext(context),
  );
  if (receipt.action !== (request.action === 'rollback' ? 'accept' : 'reject'))
    throw invalid('improvements.decision', 'Decision not available for this action');
  return receipt.preview;
}

export const improvementDecisionHandlers = {
  improvement_decision_preview: async (params, context) =>
    decisionPreviewView(await service(context).preview(params, decisionContext(context))),
  improvement_decision_history: async (params, context) =>
    (await service(context).history(params, decisionContext(context))).map((receipt) =>
      decisionReceiptView(receipt, context, params.repository),
    ),
  improvement_decision_request: async (params, context) => {
    const replay = await replayRequest(params, context);
    if (replay) return replay;
    const preview = await requestPreview(params, context);
    assertBound(params, preview);
    return requestConfirmation(params, preview, context);
  },
  improvement_decision_pending: async (
    params,
    context,
  ): Promise<ImprovementDecisionConfirmation> => {
    const pending = pendingConfirmation(params.confirmationId, context);
    const receipt = await replayRequest(pending.request, context);
    if (receipt)
      return {
        request: pending.request,
        expiresAt: pending.expiresAt,
        preview: receipt.preview,
        receipt,
      };
    // Recheck current rights separately; never substitute a newer candidate for the bound one.
    await service(context).history(
      { repository: pending.request.repository, proposalId: pending.preview.proposalId },
      decisionContext(context),
    );
    requireWrite(pending.request.repository, pending.preview, context);
    let staleReason: string | undefined;
    let currentPreview = pending.preview;
    try {
      currentPreview = await requestPreview(pending.request, context);
      assertBound(pending.request, currentPreview);
    } catch (error) {
      staleReason =
        isAppError(error) && error.code === 'improvements.publication_blocked'
          ? error.message
          : 'The original preview is stale or no longer available; accept is blocked';
    }
    // A failed asynchronous refresh must not turn revoked access into a stale-data response.
    await service(context).history(
      { repository: pending.request.repository, proposalId: pending.preview.proposalId },
      decisionContext(context),
    );
    requireWrite(pending.request.repository, currentPreview, context);
    return {
      request: pending.request,
      expiresAt: pending.expiresAt,
      preview: decisionPreviewView(pending.preview),
      ...(staleReason ? { staleReason } : {}),
    };
  },
  improvement_decision_confirm: async (params, context): Promise<DecisionReceipt> => {
    // A session authenticates identity, not consent. Both paths require native-presence attestation.
    const user =
      'session' in params ? context.services.identity.sessions.resolve(params.session) : null;
    if ('session' in params && !user)
      throw appError('forbidden', 'improvements.session', 'A live panel session is required');
    const trusted = user ? { ...context, actor: actorOf(user) } : context;
    const { request } = pendingConfirmation(params.confirmationId, trusted);
    const replay = await replayRequest(request, trusted);
    if (replay) return replay;
    const settings = context.services.config.serverSettings();
    if (!('session' in params) && typeof settings !== 'string' && settings.enabled)
      throw appError('forbidden', 'improvements.session', 'Use a signed-in panel session');
    guard({ method: 'improvement_decision_request', params: request }, trusted);
    const proof =
      'session' in params
        ? decisionContext(trusted, params.session, request, params.localProof)
        : trusted.services.improvementDecisionContexts.confirmedLocal(params.localProof, request);
    const decisions = service(trusted);
    // Keep the bound request until expiry so a lost response can read the same durable receipt.
    if (request.action === 'accept' || request.action === 'reject')
      return decisionReceiptView(
        await decisions.decide(
          { ...request, outcome: request.action === 'accept' ? 'accepted' : 'rejected' },
          proof,
        ),
        trusted,
        request.repository,
      );
    return request.action === 'rollback'
      ? decisionReceiptView(await decisions.rollback(request, proof), trusted, request.repository)
      : decisionReceiptView(await decisions.reset(request, proof), trusted, request.repository);
  },
} satisfies Partial<HandlerTable>;
