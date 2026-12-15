import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { confirmThroughPanel, replayPanelAfterRestart } from './improvement-decision-panel.ts';
const transportLoss = vi.hoisted(() => ({ next: false }));
vi.mock('../../src/presentation/ipc/client/index.ts', async (original) => {
  const actual = await original<typeof import('../../src/presentation/ipc/client/index.ts')>();
  return {
    ...actual,
    request: async (...args: Parameters<typeof actual.request>) => {
      const value = await actual.request(...args);
      if (transportLoss.next && args[1] === 'improvement_decision_confirm') {
        transportLoss.next = false;
        throw new Error('Receipt response lost after commit');
      }
      return value;
    },
  };
});
vi.mock('../../src/platform/process/index.ts', async (original) => ({
  ...(await original<typeof import('../../src/platform/process/index.ts')>()),
  confirmNativeDecision: vi.fn(async () => true),
}));
import type {
  DecisionPreview,
  DecisionReceipt,
} from '../../src/presentation/ipc/contract/index.ts';
import { GenerationRepository } from '../../src/feature/improvements/repositories/generation.ts';
import { candidateSuppression } from '../../src/feature/improvements/services/generation/suppression.ts';
import { observeGit, type GitCall } from '../../src/platform/git/runner.ts';
import { git, harness, startRun, until, type Harness } from './harness.ts';
import {
  DECISION_CONFIG,
  DECISION_PROMPT,
  decisionAgents,
  decisionPolicy,
  decisionRecommendation,
  decisionStates,
} from './improvement-decision-fixture.ts';

let current: Harness | null = null;
afterEach(async () => {
  observeGit(null);
  await current?.close();
  current = null;
  vi.restoreAllMocks();
});

async function confirm(h: Harness, preview: DecisionPreview, action: 'accept' | 'reject') {
  const command = {
    repository: h.repo,
    proposalId: preview.proposalId,
    expectedRevision: preview.expectedRevision,
    previewDigest: preview.previewDigest,
    requestId: `daemon-${action}`,
    action,
  };
  const pending = (await h.call('improvement_decision_request', command)) as {
    status: string;
    confirmationId: string;
  };
  expect(pending.status).toBe('confirmation_required');
  const index = readFileSync(join(h.repo, '.git', 'index'));
  const calls: GitCall[] = [];
  observeGit((call) => calls.push(call));
  try {
    const receipt = await confirmThroughPanel(h, command, pending.confirmationId, () => {
      transportLoss.next = true;
    });
    expect(await h.call('improvement_decision_request', command)).toEqual(receipt);
    expect(readFileSync(join(h.repo, '.git', 'index'))).toEqual(index);
    expect(
      calls.filter(({ args }) => args.some((arg) => ['add', 'commit', 'push'].includes(arg))),
    ).toEqual([]);
    return receipt;
  } finally {
    observeGit(null);
  }
}

async function replayAfterRestart(h: Harness, receipt: DecisionReceipt) {
  await replayPanelAfterRestart(h, receipt);
  expect(
    await h.call('improvement_decision_request', {
      action: receipt.action as 'accept' | 'reject',
      repository: h.repo,
      proposalId: receipt.proposalId,
      expectedRevision: receipt.expectedRevision,
      previewDigest: receipt.previewDigest,
      requestId: receipt.requestId,
    }),
  ).toEqual(receipt);
  expect(
    await h.call('improvement_decision_request', {
      action: receipt.action as 'accept' | 'reject',
      repository: h.repo,
      proposalId: receipt.proposalId,
      expectedRevision: receipt.expectedRevision,
      previewDigest: receipt.previewDigest,
      requestId: 'alternate-after-restart',
    }),
  ).toEqual(receipt);
  const bound = {
    repository: h.repo,
    proposalId: receipt.proposalId,
    expectedRevision: receipt.expectedRevision,
    previewDigest: receipt.previewDigest,
    requestId: 'conflicting-after-restart',
  };
  await expect(
    h.call('improvement_decision_request', {
      ...bound,
      action: receipt.action === 'accept' ? 'reject' : 'accept',
    }),
  ).rejects.toThrow('different decision');
  await expect(
    h.call('improvement_decision_request', {
      ...bound,
      action: receipt.action as 'accept' | 'reject',
      previewDigest: 'different',
    }),
  ).rejects.toThrow('different decision');
}

describe('daemon improvement decisions', () => {
  it('accepts a real recommendation only for future tasks and preserves git and existing snapshots', async () => {
    const h = (current = await harness(
      DECISION_CONFIG,
      { EXPERIMENTAL_IMPROVEMENTS: '1' },
      decisionAgents(),
    ));
    await decisionPolicy(h);
    const head = git(h.repo, 'rev-parse', 'HEAD');
    const index = git(h.repo, 'ls-files', '--stage');
    const status = git(h.repo, 'status', '--porcelain');
    const saved = await decisionRecommendation(h);
    const proposal = saved.entities.find((entity) => entity.kind === 'proposal')!;
    const preview = (await h.call('improvement_decision_preview', {
      repository: h.repo,
      proposalId: proposal.id,
    })) as DecisionPreview;
    expect(preview).toMatchObject({ pipeline: 'feature', step: 'review', sourceKind: 'managed' });
    expect(preview.diff).toContain(DECISION_PROMPT);
    const sourceFile = join(h.repo, 'aip', 'pipelines', 'feature.yaml');
    const source = readFileSync(sourceFile, 'utf8');
    const configured = structuredClone(h.running.application.services.config.load(h.repo));

    h.script({ code: [{ waitFor: h.gate('ordinary'), write: { 'ordinary.txt': 'done\n' } }] });
    const old = await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      autoDeliver: false,
      groups: [{ title: 'Before acceptance', task: 'Keep the pinned snapshot' }],
    });
    const states = () => h.running.application.services.runs.states;
    await until('the ordinary task to start before acceptance', () =>
      states()
        .get(old.runId)
        .groups.some((group) => group.attempts.some((a) => a.status === 'running')),
    );
    const pinned = structuredClone(states().get(old.runId).run.config);
    expect(pinned.pipelines[0]!.steps[1]!.additionalPrompt).toBeNull();
    const receipt = await confirm(h, preview, 'accept');
    expect(receipt).toMatchObject({
      action: 'accept',
      proposalId: proposal.id,
      actor: expect.any(String),
    });
    expect(decisionStates(h)[0]?.stage).toBe('accepted');
    expect(states().get(old.runId).run.config).toEqual(pinned);
    expect((await h.status(old.runId)).finished).toBe(false);
    const fresh = await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      autoDeliver: false,
      groups: [{ title: 'After acceptance', task: 'Use the approved configuration' }],
    });
    const changed = structuredClone(pinned);
    changed.pipelines[0]!.steps[1]!.additionalPrompt = DECISION_PROMPT;
    expect(states().get(fresh.runId).run.config).toEqual(changed);
    expect(readFileSync(sourceFile, 'utf8')).toBe(source);
    expect(git(h.repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(h.repo, 'ls-files', '--stage')).toBe(index);
    expect(git(h.repo, 'status', '--porcelain')).toBe(status);
    h.open('ordinary');
    await h.waitFor(old.runId, (view) => view.finished);
    await h.waitFor(fresh.runId, (view) => view.finished);
    await h.restart();
    await replayAfterRestart(h, receipt);
    expect(states().get(old.runId).run.config).toEqual(pinned);
    expect(states().get(fresh.runId).run.config).toEqual(changed);
    configured.pipelines[0]!.steps[1]!.additionalPrompt = DECISION_PROMPT;
    expect(h.running.application.services.config.load(h.repo)).toEqual(configured);
    expect(
      await h.call('improvement_decision_history', { repository: h.repo, proposalId: proposal.id }),
    ).toEqual([receipt]);
  }, 90_000);

  it('rejects without a reason and suppresses repeated known evidence after restart', async () => {
    const agents = decisionAgents();
    const h = (current = await harness(
      DECISION_CONFIG,
      { EXPERIMENTAL_IMPROVEMENTS: '1' },
      agents,
    ));
    await decisionPolicy(h);
    const head = git(h.repo, 'rev-parse', 'HEAD');
    const index = git(h.repo, 'ls-files', '--stage');
    const baseline = structuredClone(h.running.application.services.config.load(h.repo));
    const saved = await decisionRecommendation(h);
    const proposal = saved.entities.find((entity) => entity.kind === 'proposal')!;
    const preview = (await h.call('improvement_decision_preview', {
      repository: h.repo,
      proposalId: proposal.id,
    })) as DecisionPreview;
    const receipt = await confirm(h, preview, 'reject');
    expect(receipt).toMatchObject({ action: 'reject' });
    expect(receipt.reason).toBeUndefined();
    expect(decisionStates(h)[0]?.stage).toBe('rejected');
    const rejected = structuredClone(decisionStates(h));
    const suppressionRows = () =>
      h.running.application.database
        .prepare('SELECT * FROM improvement_candidate_suppressions')
        .all();
    const suppression = suppressionRows();
    expect(suppression).toHaveLength(1);
    await h.restart();
    await replayAfterRestart(h, receipt);
    for (let pass = 0; pass < 3; pass += 1)
      await h.running.application.services.improvements.discovery.tick();
    expect(decisionStates(h)).toEqual(rejected);
    expect(suppressionRows()).toEqual(suppression);
    const hypothesis = saved.entities.find((entity) => entity.kind === 'hypothesis')!;
    const candidate = saved.entities.find((entity) => entity.kind === 'candidate')!;
    expect(
      candidateSuppression(
        new GenerationRepository(h.running.application.database),
        {
          ...hypothesis,
          id: 'renamed-hypothesis',
          hypothesis: 'The same operation, rephrased',
          evidenceRootIds: [...hypothesis.sourceRootIds, ...hypothesis.sourceRootIds],
        },
        2,
        candidate.provenance!.operation,
      ),
    ).toEqual({ blocked: true, previousDecisions: [receipt.id] });
    expect(agents.improvementAnalyzer.analyze).toHaveBeenCalledTimes(1);
    expect(agents.improvementGenerator.generate).toHaveBeenCalledTimes(1);
    expect(
      h.running.application.database
        .prepare('SELECT COUNT(*) AS n FROM runs WHERE probe_of IS NOT NULL')
        .get(),
    ).toEqual({ n: 12 });
    expect(h.running.application.services.config.load(h.repo)).toEqual(baseline);
    expect(git(h.repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(h.repo, 'ls-files', '--stage')).toBe(index);
    expect(
      await h.call('improvement_decision_history', { repository: h.repo, proposalId: proposal.id }),
    ).toEqual([receipt]);
  }, 90_000);
});
