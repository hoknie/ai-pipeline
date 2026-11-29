import { expect, it } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { createImprovementsServices } from '../../../src/feature/improvements/services/index.ts';
import { improvementHandlers } from '../../../src/presentation/ipc/handlers/improvements/handlers.ts';
import type { IpcContext } from '../../../src/presentation/ipc/handlers/types.ts';
import type { TerminalFact } from '../../../src/feature/improvements/types/index.ts';

it('projects one-of-two, cooldown and budget reason without exposing unreadable evidence', async () => {
  const database = new Database(':memory:');
  try {
    let now = 1000;
    const services = createImprovementsServices({
      database,
      now: () => now,
      policy: { resolve: () => ({ mode: 'proposals', revision: 'v' }) },
    });
    const fact = (id: string, rootId = id): TerminalFact => ({
      id,
      rootId,
      repository: '/repo',
      pipeline: 'p',
      step: 'review',
      origin: 'ordinary',
      reason: 'review_return',
      at: 1000,
      evidenceRef: `runs/${rootId}`,
    });
    services.detection.recordTerminal({ stream: 'history', watermark: 1, facts: [fact('a')] });
    let hidden = false;
    const context = {
      actor: { kind: 'user' },
      services: {
        improvements: services,
        registry: { resolve: async () => '/repo' },
        config: {
          resolveImprovementPolicy: () => ({ history_window: 100, min_roots: 2, cooldown: 10 }),
        },
        runs: {
          states: {
            metadata: (id: string) => ({
              repository: '/repo',
              pipeline: 'p',
              author: id,
              tags: [],
            }),
          },
        },
        tags: { of: () => [] },
        access: {
          can: (_actor: unknown, action: string, resource: { author?: string }) =>
            !(hidden && action === 'run.read' && resource.author === 'b'),
        },
      },
    } as unknown as IpcContext;
    const list = () => improvementHandlers.improvement_list({ repository: '/repo' }, context);
    expect(await list()).toMatchObject({
      total: 0,
      items: [],
      detection: [{ used: 1, required: 2, status: 'insufficient_roots', evidenceRefs: ['runs/a'] }],
    });
    services.detection.recordTerminal({ stream: 'history', watermark: 2, facts: [fact('b')] });
    const policy = {
      repository: '/repo',
      pipeline: 'p',
      threshold: 2,
      windowMs: 100_000,
      cooldownMs: 10_000,
    };
    const claim = services.detection.claim(
      services.detection.selectPatterns(policy)[0]!.patternKey,
      policy,
    )!;
    services.detection.updateClaim(claim.id, 'claimed', {
      status: 'failed',
      reason: 'improvements.budget_exhausted',
    });
    expect(await list()).toMatchObject({
      detection: [
        {
          used: 2,
          status: 'cooldown',
          cooldownUntil: 11000,
          analysisReason: 'improvements.budget_exhausted',
        },
      ],
    });
    hidden = true;
    expect(await list()).toMatchObject({ total: 0, detection: [] });
    const other = {
      ...context,
      services: { ...context.services, registry: { resolve: async () => '/other' } },
    } as unknown as IpcContext;
    expect(
      await improvementHandlers.improvement_list({ repository: '/other' }, other),
    ).toMatchObject({ detection: [] });
    // The current window no longer contains b, but the analysis was paid for and
    // produced from a snapshot containing b. Its reason must remain private.
    now = 102_000;
    services.detection.recordTerminal({
      stream: 'history',
      watermark: 3,
      facts: [{ ...fact('c'), at: now }],
    });
    expect(await list()).toMatchObject({
      detection: [{ sourceRootIds: ['c'], analysisReason: undefined }],
    });
    hidden = false;
    expect(await list()).toMatchObject({
      detection: [{ sourceRootIds: ['c'], analysisReason: 'improvements.budget_exhausted' }],
    });
  } finally {
    database.close();
  }
});
