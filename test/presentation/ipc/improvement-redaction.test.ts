import { describe, expect, it } from 'vitest';
import type { ImprovementDetail } from '../../../src/feature/improvements/types/index.ts';
import { improvementHandlers } from '../../../src/presentation/ipc/handlers/improvements/handlers.ts';
import type { IpcContext } from '../../../src/presentation/ipc/handlers/types.ts';

const secret = 'GLOBAL_RUNTIME_ENV_SECRET_R8';

function fixture() {
  const candidate = {
    kind: 'candidate' as const,
    repository: '/repo',
    pipeline: 'pipeline',
    improvementId: 'i',
    id: 'candidate',
    rev: 1,
    policyRevision: 'v',
    sourceVersions: {},
    sourceRootIds: [],
    hypothesisId: 'hypothesis',
    baseDigest: 'base',
    resultDigest: 'result',
    baseSnapshot: JSON.stringify({ runtime: { env: { TOKEN: secret } } }),
    resultSnapshot: JSON.stringify({ runtime: { env: { TOKEN: secret } }, changed: true }),
    diff: `-TOKEN: ${secret}\n+TOKEN: ${secret}\n+changed: true`,
  };
  const detail: ImprovementDetail = {
    state: {
      repository: '/repo',
      pipeline: 'pipeline',
      id: 'i',
      rev: 1,
      policyRevision: 'v',
      stage: 'candidate',
      entities: [candidate],
      createdAt: 1,
      updatedAt: 1,
    },
    history: [
      {
        eventId: 'event',
        revision: 1,
        at: 1,
        event: { type: 'candidate', entity: candidate },
        intent: {
          id: 'intent',
          kind: 'probe',
          payload: {
            candidate,
            nested: { runtime: { env: { TOKEN: secret } } },
            [secret]: secret,
          },
        },
      },
    ],
  };
  return { candidate, detail };
}

function context(detail: ImprovementDetail, kind: 'local' | 'user'): IpcContext {
  return {
    actor: { kind, id: 'viewer' },
    services: {
      registry: { resolve: async () => '/repo' },
      config: {
        resolveImprovementPolicy: () => ({ history_window: 100, min_roots: 2, cooldown: 10 }),
      },
      access: { can: () => true },
      improvements: {
        detection: { claims: () => [], selectPatterns: () => [] },
        agentBudget: { reservations: () => [] },
        state: {
          metadata: () => [{ id: 'i', repository: '/repo', sourceRootIds: [] }],
          list: () => ({ items: [detail.state], total: 1, limit: 50, offset: 0 }),
          show: () => detail,
        },
      },
    },
  } as unknown as IpcContext;
}

describe('improvement handler secret redaction', () => {
  it.each(['local', 'user'] as const)(
    'redacts list and show for %s without modifying storage',
    async (kind) => {
      const { candidate, detail } = fixture();
      const original = structuredClone(detail);
      const ctx = context(detail, kind);
      const page = await improvementHandlers.improvement_list({ repository: '/repo' }, ctx);
      const shown = await improvementHandlers.improvement_show(
        { repository: '/repo', id: 'i' },
        ctx,
      );
      for (const response of [page, shown]) expect(JSON.stringify(response)).not.toContain(secret);
      const redacted = { ...candidate, baseSnapshot: '', resultSnapshot: '', diff: '' };
      expect(page.items[0]?.entities).toEqual([redacted]);
      expect(shown.state.entities).toEqual([redacted]);
      expect(shown.history[0]?.event).toEqual({ type: 'candidate', entity: redacted });
      expect(shown.history[0]?.intent).toEqual({ id: 'intent', kind: 'probe', payload: {} });
      expect(detail).toEqual(original);
      expect(candidate.baseSnapshot).toContain(secret);
    },
  );
});
