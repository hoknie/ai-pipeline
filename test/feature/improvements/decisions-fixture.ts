import { vi } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { createImprovementsServices } from '../../../src/feature/improvements/services/index.ts';
import type {
  DecisionBinding,
  DecisionEdit,
  ProbePlanSnapshot,
} from '../../../src/feature/improvements/types/index.ts';
import { command, events, scope } from './fixtures.ts';

export function decisionsFixture(database = new Database(':memory:'), seed = true) {
  let stale = false;
  const verify = vi.fn(() => {
    if (stale) throw new Error('Sources stale');
  });
  const comparison = vi.fn(async () => ({
    comparisonRef: 'comparison',
    finished: true,
    outcome: 'positive' as 'positive' | 'insufficient' | 'unsafe',
    winner: 'candidate' as 'candidate' | null,
    decisivePairs: 6,
    pValue: 0.03125,
    allPairsStrictlyBetter: true,
    allChecksKnown: true,
  }));
  const authorize = vi.fn(async () => ({ actor: 'operator' }));
  const confirm = vi.fn(async () => {});
  const policy = vi.fn(
    (): { mode: 'automatic_probes' | 'off' | 'proposals'; revision: string } => ({
      mode: 'automatic_probes',
      revision: 'policy',
    }),
  );
  const preview = vi.fn((b: DecisionBinding): DecisionEdit => ({
    ...scope,
    sourceKind: 'managed',
    file: '/project/swarm.yaml',
    step: 'review',
    before: '# keep\nold',
    after: '# keep\nnew',
    diff: '-old\n+new',
    sourceVersions: { config: 'v1' },
    beforeSnapshot: b.candidate.baseSnapshot,
    afterSnapshot: b.candidate.resultSnapshot,
    operation: b.candidate.provenance!.operation,
    tree: { version: 'new' },
    baseSourceVersions: { config: 'v1' },
  }));
  const services = createImprovementsServices({
    database,
    now: () => 100,
    policy: { resolve: policy },
    decisionAuthorization: { authorize, confirm },
    decisionComparison: { verify: comparison },
    decisionEditor: {
      verify,
      preview,
    },
  });
  if (seed) {
    events()
      .slice(0, 8)
      .forEach((event, i) => services.state.record(command(i + 1, event)));
    const candidate = services.state
      .show({ repository: scope.repository, id: 'one' })
      .state.entities.find((e) => e.kind === 'candidate')!;
    const plan: ProbePlanSnapshot = {
      rootRunId: 'root-a',
      sourceGroup: 'g',
      task: 't',
      baseCommit: 'head',
      repetitions: 6,
      baseline: {
        variant: 'baseline',
        config: candidate.baseSnapshot,
        digest: candidate.baseDigest,
      },
      candidate: {
        variant: 'candidate',
        config: candidate.resultSnapshot,
        digest: candidate.resultDigest,
      },
    };
    database.prepare('INSERT INTO improvement_probe_intents VALUES (?, ?, ?, ?)').run(
      'probe',
      'one',
      'candidate',
      JSON.stringify({
        id: 'probe',
        improvementId: 'one',
        candidateId: 'candidate',
        ...scope,
        policyRevision: 'policy',
        status: 'done',
        plan,
        experimentId: 'experiment-run',
        comparisonRef: 'comparison',
        reason: null,
        updatedAt: 100,
      }),
    );
  }
  const decisions = services.decisions!;
  const context = { session: 'trusted-session' };
  return {
    database,
    services,
    decisions,
    context,
    verify,
    preview,
    comparison,
    authorize,
    confirm,
    policy,
    stale: () => {
      stale = true;
    },
    async input(requestId = 'request') {
      const preview = await decisions.preview(
        { repository: scope.repository, proposalId: 'proposal' },
        context,
      );
      return {
        repository: scope.repository,
        proposalId: 'proposal',
        expectedRevision: preview.expectedRevision,
        previewDigest: preview.previewDigest,
        requestId,
        outcome: 'accepted' as const,
      };
    },
  };
}
