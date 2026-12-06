import { actorOf, type Actor } from '../../../feature/identity/types/index.ts';
import type { IdentityServices } from '../../../feature/identity/services/index.ts';
import type { AccessService } from '../../../feature/access/services/index.ts';
import type { Resource } from '../../../feature/access/types/index.ts';
import type { ImprovementDecisionAuthorizationPort } from '../../../feature/improvements/ports/index.ts';
import type {
  DecisionAction,
  DecisionAuthorization,
  DecisionCommand,
  DecisionControlCommand,
  DecisionContext,
} from '../../../feature/improvements/types/index.ts';
import { appError } from '../../../platform/errors/index.ts';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { confirmNativeDecision, type DecisionPresence } from '../../../platform/process/index.ts';

type Consent = (DecisionCommand | DecisionControlCommand) & { action: DecisionAction };
interface LocalAttestation {
  sessionId: string;
  expiresAt: number;
  signature: string;
}
interface Proof {
  actor: Actor;
  credential?: string;
  localBrowser?: boolean;
  request?: Consent;
  expiresAt: number;
  used: boolean;
}
export interface DecisionAuthorizationDependencies {
  identity: IdentityServices;
  access: Pick<AccessService, 'can'>;
  sourceResource(id: string): Resource | null;
  now(): number;
  presence?: DecisionPresence;
}

const denied = () =>
  appError(
    'forbidden',
    'improvements.authorization',
    'Decision access denied; confirm in a live panel session',
  );

/** Opaque contexts are registered by identity, not accepted as actor/consent assertions in JSON. */
export function createDecisionAuthorization(deps: DecisionAuthorizationDependencies) {
  const localPanelAuthority = panelAuthority(deps.now);
  const proofs = new WeakMap<object, Proof>();
  const issue = (proof: Proof): DecisionContext => {
    const session = {};
    proofs.set(session, proof);
    return { session };
  };
  const proofOf = (context: DecisionContext): Proof => {
    if (!context.session || typeof context.session !== 'object') throw denied();
    const proof = proofs.get(context.session);
    if (!proof || proof.expiresAt <= deps.now()) throw denied();
    return proof;
  };
  const authorization = authorizationPort(deps, proofOf);
  return {
    authorization,
    localPanelAuthority: presenceAuthority(deps, localPanelAuthority),
    confirmedLocal: (attestation: LocalAttestation, request: Consent) => {
      localPanelAuthority.verify(attestation, request);
      return issue({
        actor: { kind: 'local' },
        localBrowser: true,
        request: structuredClone(request),
        expiresAt: attestation.expiresAt,
        used: false,
      });
    },
    read: (actor: Actor) => issue({ actor, expiresAt: deps.now() + 300_000, used: false }),
    confirmed: (credential: string, request: Consent, attestation: LocalAttestation) => {
      const user = deps.identity.sessions.resolve(credential);
      if (!user || !attestation || attestation.sessionId !== credential) throw denied();
      localPanelAuthority.verify(attestation, request);
      return issue({
        actor: actorOf(user),
        credential,
        request: structuredClone(request),
        expiresAt: attestation.expiresAt,
        used: false,
      });
    },
  };
}

function actorOfProof(deps: DecisionAuthorizationDependencies, proof: Proof): Actor {
  if (proof.credential) {
    const user = deps.identity.sessions.resolve(proof.credential);
    if (!user || proof.actor.kind !== 'user' || user.id !== proof.actor.user.id) throw denied();
    return actorOf(user);
  }
  if (proof.actor.kind !== 'user') return proof.actor;
  const user = deps.identity.users.byId(proof.actor.user.id);
  if (!user || user.disabled) throw denied();
  return actorOf(user);
}

function authorizationPort(
  deps: DecisionAuthorizationDependencies,
  proofOf: (context: DecisionContext) => Proof,
): ImprovementDecisionAuthorizationPort {
  return {
    authorize: async (context, input) => {
      const proof = proofOf(context);
      const actor = actorOfProof(deps, proof);
      if (
        input.action !== 'read' &&
        (!(proof.credential || proof.localBrowser) || !matches(proof.request, input))
      )
        throw denied();
      checkDecisionRights(deps, actor, input);
      return { actor: actor.kind === 'user' ? actor.user.id : actor.kind };
    },
    confirm: async (context, input) => {
      const proof = proofOf(context);
      if (proof.used || !(proof.credential || proof.localBrowser) || !matches(proof.request, input))
        throw denied();
      checkDecisionRights(deps, actorOfProof(deps, proof), input);
      proof.used = true;
    },
  };
}

function presenceAuthority(
  deps: DecisionAuthorizationDependencies,
  authority: ReturnType<typeof panelAuthority>,
) {
  let busy = false;
  return {
    confirm: async (request: Consent, sessionId: string, expiresAt: number, pipeline: string) => {
      if (busy) throw denied();
      busy = true;
      try {
        const bound = structuredClone(request);
        if (
          !(await (deps.presence ?? confirmNativeDecision)({
            action: bound.action,
            repository: bound.repository,
            pipeline,
            expectedRevision: bound.expectedRevision,
            previewDigest: bound.previewDigest,
            target: 'proposalId' in bound ? bound.proposalId : bound.decisionId,
            requestId: bound.requestId,
            ...('reason' in bound && bound.reason !== undefined ? { reason: bound.reason } : {}),
          }))
        )
          throw appError(
            'forbidden',
            'improvements.user_presence',
            'Independent native confirmation was cancelled or is unavailable; no decision was applied',
          );
        return authority.sign(bound, sessionId, expiresAt);
      } finally {
        busy = false;
      }
    },
  };
}

function matches(request: Consent | undefined, input: DecisionAuthorization): boolean {
  return (
    request !== undefined &&
    input.action === request.action &&
    input.repository === request.repository &&
    input.expectedRevision === request.expectedRevision &&
    input.previewDigest === request.previewDigest &&
    input.requestId === request.requestId &&
    (!('proposalId' in request) || input.proposalId === request.proposalId) &&
    ('decisionId' in request
      ? input.decisionId === request.decisionId
      : input.decisionId === undefined) &&
    ('reason' in request ? input.reason === request.reason : input.reason === undefined)
  );
}

function checkDecisionRights(
  deps: DecisionAuthorizationDependencies,
  actor: Actor,
  input: DecisionAuthorization,
): void {
  const resource = { repository: input.repository, pipeline: input.pipeline };
  if (
    !deps.access.can(actor, 'project.read', resource) ||
    !deps.access.can(actor, 'config.read', resource) ||
    (input.action !== 'read' && !deps.access.can(actor, 'config.write', resource))
  )
    throw denied();
  for (const root of new Set(input.sourceRootIds)) {
    const source = deps.sourceResource(root);
    if (
      !source ||
      !deps.access.can(actor, 'project.read', source) ||
      !deps.access.can(actor, 'run.read', source)
    )
      throw denied();
  }
}

function panelAuthority(now: () => number) {
  const key = randomBytes(32);
  const signature = (request: Consent, sessionId: string, expiresAt: number) =>
    createHmac('sha256', key)
      .update(
        JSON.stringify([
          request.action,
          request.repository,
          'proposalId' in request ? request.proposalId : request.decisionId,
          request.expectedRevision,
          request.previewDigest,
          request.requestId,
          'reason' in request ? (request.reason ?? null) : null,
          sessionId,
          expiresAt,
        ]),
      )
      .digest('hex');
  return {
    sign: (request: Consent, sessionId: string, expiresAt: number): LocalAttestation => ({
      sessionId,
      expiresAt,
      signature: signature(request, sessionId, expiresAt),
    }),
    verify: (proof: LocalAttestation, request: Consent) => {
      if (
        !proof.sessionId ||
        proof.expiresAt <= now() ||
        proof.expiresAt > now() + 300_000 ||
        !/^[a-f0-9]{64}$/.test(proof.signature)
      )
        throw denied();
      const expected = signature(request, proof.sessionId, proof.expiresAt);
      if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(proof.signature, 'hex')))
        throw denied();
    },
  };
}
