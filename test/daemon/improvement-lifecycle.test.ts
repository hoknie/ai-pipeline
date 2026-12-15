import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  DecisionPreview,
  DecisionReceipt,
  ImprovementDecisionRequest,
  ImprovementSettingsView,
} from '../../src/presentation/ipc/contract/index.ts';
import { startWebServer } from '../../src/presentation/web/server.ts';
import { terminalFacts } from '../../src/app/improvements/history.ts';
import { probeInputKeys } from '../../src/feature/runs/types/index.ts';
import { copyTemplateRepo } from '../fixtures/template-repo.ts';
import {
  browserAvailability,
  browserDecision,
  lifecycleAuthority,
} from './improvement-lifecycle-browser.ts';
import { git, harness, startRun, until, type Harness } from './harness.ts';
import {
  DECISION_CONFIG,
  DECISION_PROMPT,
  decisionAgents,
  decisionPolicy,
  decisionStates,
  waitDecisionRecommendation,
} from './improvement-decision-fixture.ts';

vi.mock('../../src/platform/process/index.ts', async (original) => ({
  ...(await original<typeof import('../../src/platform/process/index.ts')>()),
  confirmNativeDecision: vi.fn(async () => true),
}));

let current: Harness | null = null;
const LIFECYCLE_CONFIG = `${DECISION_CONFIG}    untouched:
      steps:
        - { id: code, specialist: coder }
`;
afterEach(async () => {
  current?.open('ordinary');
  await current?.close();
  current = null;
});

/** No facts, hypotheses, candidates or evaluations are inserted by the test. */
async function ordinarySources(h: Harness, count = 2, winningProbes = false) {
  const counter = join(h.fakeState, 'count-Lifecycle-review');
  const previous = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0;
  h.script({
    code: winningProbes
      ? [
          ...Array.from({ length: count * 2 }, () => ({ verdict: 'done' })),
          ...Array.from({ length: 12 }, (_, i) =>
            i % 2 === 0
              ? { verdict: 'done' }
              : { write: { 'lifecycle-result.txt': 'verified candidate\n' } },
          ),
        ]
      : [{ verdict: 'done' }],
    review: [
      ...Array.from({ length: previous }, () => ({ verdict: 'done' })),
      ...Array.from({ length: count }, () => [
        { verdict: 'rejected', feedback: 'Verification evidence is missing' },
        { verdict: 'done' },
      ]).flat(),
    ],
  });
  const ids: string[] = [];
  for (let index = 0; index < count; index++) {
    const task = `Implement independent request ${previous + index}`;
    const created = await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      autoDeliver: false,
      groups: [{ title: 'Lifecycle', task }],
    });
    await h.waitFor(created.runId, (view) => view.finished);
    const state = h.running.application.services.runs.states.get(created.runId);
    expect(terminalFacts(state)).toEqual([
      expect.objectContaining({ rootId: created.runId, step: 'review', reason: 'review_return' }),
    ]);
    ids.push(created.runId);
  }
  return ids;
}

async function confirm(
  h: Harness,
  preview: DecisionPreview,
  action: 'accept' | 'reject',
  sourceRunId: string,
) {
  if (process.env.AIP_IMPROVEMENTS_BROWSER === '1')
    return browserDecision(h, preview, action, sourceRunId);
  const command = {
    repository: h.repo,
    proposalId: preview.proposalId,
    expectedRevision: preview.expectedRevision,
    previewDigest: preview.previewDigest,
    requestId: `lifecycle-${action}`,
    action,
  };
  return panelCommand(h, command);
}

async function panelCommand(h: Harness, command: ImprovementDecisionRequest) {
  const pending = (await h.call('improvement_decision_request', command)) as {
    confirmationId: string;
  };
  const web = await startWebServer({
    socket: h.socket,
    auth: 'none',
    decisionAuthority: lifecycleAuthority(h),
  });
  try {
    const page = await fetch(web.url);
    const cookie = page.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    const response = await fetch(`${web.url}api/improvements/decisions/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: new URL(web.url).origin, cookie },
      body: JSON.stringify({ confirmationId: pending.confirmationId }),
    });
    expect(response.status).toBe(200);
    const receipt = (await response.json()) as DecisionReceipt;
    expect(await h.call('improvement_decision_request', command)).toEqual(receipt);
    return receipt;
  } finally {
    await web.close();
  }
}

async function savedConfirmation(
  h: Harness,
  preview: DecisionPreview,
  action: 'accept' | 'reject',
) {
  const command = {
    repository: h.repo,
    proposalId: preview.proposalId,
    action,
    expectedRevision: preview.expectedRevision,
    previewDigest: preview.previewDigest,
    requestId: `gate-saved-${action}`,
  };
  const pending = (await h.call('improvement_decision_request', command)) as {
    confirmationId: string;
  };
  const localProof = await lifecycleAuthority(h).confirm(
    command,
    'gate-saved-browser-session',
    Date.now() + 180_000,
    preview.pipeline,
  );
  return { confirmationId: pending.confirmationId, localProof };
}

describe('ordinary tasks to automatic improvement to human decision', () => {
  it('does not spend research resources on real repeated sources while off', async () => {
    const agents = decisionAgents();
    const h = (current = await harness(
      DECISION_CONFIG,
      { EXPERIMENTAL_IMPROVEMENTS: '1' },
      agents,
    ));
    await ordinarySources(h);
    await h.running.application.services.improvements.discovery.tick();
    expect(agents.improvementAnalyzer.analyze).not.toHaveBeenCalled();
    expect(agents.improvementGenerator.generate).not.toHaveBeenCalled();
    expect(decisionStates(h)).toEqual([]);
    expect(
      h.running.application.database
        .prepare('SELECT COUNT(*) AS n FROM runs WHERE probe_of IS NOT NULL')
        .get(),
    ).toEqual({ n: 0 });
  }, 60_000);
  it('stops at a hypothesis in proposals mode with real independent sources', async () => {
    const agents = decisionAgents();
    const h = (current = await harness(
      DECISION_CONFIG,
      { EXPERIMENTAL_IMPROVEMENTS: '1' },
      agents,
    ));
    await decisionPolicy(h, 'proposals');
    await ordinarySources(h);
    await until(
      'the proposals-only hypothesis',
      () => decisionStates(h)[0]?.stage === 'hypothesis',
      30_000,
    );
    expect(agents.improvementAnalyzer.analyze).toHaveBeenCalledTimes(1);
    expect(agents.improvementGenerator.generate).not.toHaveBeenCalled();
    expect(
      h.running.application.database
        .prepare('SELECT COUNT(*) AS n FROM runs WHERE probe_of IS NOT NULL')
        .get(),
    ).toEqual({ n: 0 });
    await h.restart();
    await h.running.application.services.improvements.discovery.tick();
    expect(decisionStates(h)[0]?.stage).toBe('hypothesis');
    expect(agents.improvementAnalyzer.analyze).toHaveBeenCalledTimes(1);
    expect(agents.improvementGenerator.generate).not.toHaveBeenCalled();
  }, 60_000);
  it.each(['accept', 'reject'] as const)(
    'completes the %s branch without seeded history',
    async (action) => {
      const agents = decisionAgents();
      const h = (current = await harness(
        LIFECYCLE_CONFIG,
        { EXPERIMENTAL_IMPROVEMENTS: '1' },
        agents,
      ));
      const neighbor = join(dirname(h.repo), 'neighbor');
      copyTemplateRepo(neighbor, DECISION_CONFIG);
      const neighborBytes = readFileSync(join(neighbor, 'aip', 'pipelines', 'feature.yaml'));
      await h.call('repository_add', { path: neighbor });
      await decisionPolicy(h, 'automatic_probes', 1);
      const neighborConfig = structuredClone(h.running.application.services.config.load(neighbor));
      const configBefore = structuredClone(h.running.application.services.config.load(h.repo));
      // Both opt-in levels precede every source. No settings save wakes up old history.
      const sourceIds = await ordinarySources(h, 2, true);
      const sourceFile = join(h.repo, 'aip', 'pipelines', 'feature.yaml');
      const sourceBytes = readFileSync(sourceFile);
      const head = git(h.repo, 'rev-parse', 'HEAD');
      const index = readFileSync(join(h.repo, '.git', 'index'));
      const statsParams = { repository: h.repo, since: 1, until: Date.now() + 3_600_000 };
      const stats = await h.call('stats_report', statsParams);
      const lessons = await h.call('run_lessons', { runId: sourceIds[0]! });
      await h.call('queue_settings', { repository: h.repo, autopilot: true, parallel: 2 });
      const saved = await waitDecisionRecommendation(h);
      expect(agents.improvementAnalyzer.analyze).toHaveBeenCalledTimes(1);
      const facts = agents.improvementAnalyzer.analyze.mock.calls[0]![0].facts as {
        rootId: string;
      }[];
      expect(new Set(facts.map(({ rootId }) => rootId))).toEqual(new Set(sourceIds));
      expect(agents.improvementGenerator.generate).toHaveBeenCalledTimes(1);
      expect(h.running.application.services.config.load(h.repo)).toEqual(configBefore);
      expect(readFileSync(sourceFile)).toEqual(sourceBytes);
      expect(await h.call('stats_report', statsParams)).toEqual(stats);
      expect(await h.call('run_lessons', { runId: sourceIds[0]! })).toEqual(lessons);
      const probeIds = h.running.application.database
        .prepare('SELECT id FROM runs WHERE probe_of IS NOT NULL')
        .all() as { id: string }[];
      const keys = probeIds.map(({ id }) => {
        const state = h.running.application.services.runs.states.get(id);
        expect(terminalFacts(state)).toEqual([]);
        expect(state.run.config.delivery.auto).toBe(false);
        return probeInputKeys(state);
      });
      expect(new Set(keys.map((key) => key.context)).size).toBe(1);
      expect(new Set(keys.map((key) => key.config)).size).toBe(2);
      const proposal = saved.entities.find((entity) => entity.kind === 'proposal')!;
      const preview = (await h.call('improvement_decision_preview', {
        repository: h.repo,
        proposalId: proposal.id,
      })) as DecisionPreview;
      expect(preview.diff).toContain(DECISION_PROMPT);

      if (process.env.AIP_IMPROVEMENTS_BROWSER === '1')
        await browserAvailability(h, sourceIds[0]!, action);
      const previouslyIssued = await savedConfirmation(h, preview, action);

      h.script({ code: [{ waitFor: h.gate('ordinary') }], review: [{ verdict: 'done' }] });
      const old = await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        autoDeliver: false,
        groups: [{ title: 'Pinned', task: 'Keep this snapshot' }],
      });
      const pinned = structuredClone(
        h.running.application.services.runs.states.get(old.runId).run.config,
      );
      const receipt = await confirm(h, preview, action, sourceIds[0]!);
      expect(receipt.action).toBe(action);
      expect(h.running.application.services.runs.states.get(old.runId).run.config).toEqual(pinned);
      const fresh = await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        autoDeliver: false,
        groups: [{ title: 'Future', task: 'Read current configuration' }],
      });
      const expected = structuredClone(pinned);
      if (action === 'accept') expected.pipelines[0]!.steps[1]!.additionalPrompt = DECISION_PROMPT;
      expect(h.running.application.services.runs.states.get(fresh.runId).run.config).toEqual(
        expected,
      );
      expect(readFileSync(sourceFile)).toEqual(sourceBytes);
      expect(readFileSync(join(h.repo, '.git', 'index'))).toEqual(index);
      expect(git(h.repo, 'rev-parse', 'HEAD')).toBe(head);
      expect(readFileSync(join(neighbor, 'aip', 'pipelines', 'feature.yaml'))).toEqual(
        neighborBytes,
      );
      expect(h.running.application.services.config.load(neighbor)).toEqual(neighborConfig);
      h.open('ordinary');
      await h.waitFor(old.runId, (view) => view.finished);
      await h.waitFor(fresh.runId, (view) => view.finished);
      const calls = readFileSync(join(h.fakeState, 'calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(
          (line) =>
            JSON.parse(line) as { cwd: string; step: string; prompt: string; message: string },
        );
      const review = calls.find((call) => call.cwd.includes(fresh.runId) && call.step === 'review');
      expect(review).toBeDefined();
      expect(`${review!.prompt}\n${review!.message}`.includes(DECISION_PROMPT)).toBe(
        action === 'accept',
      );
      const oldReview = calls.find(
        (call) => call.cwd.includes(old.runId) && call.step === 'review',
      );
      expect(oldReview).toBeDefined();
      expect(`${oldReview!.prompt}\n${oldReview!.message}`).not.toContain(DECISION_PROMPT);
      const terminal = structuredClone(decisionStates(h));
      const acceptedConfiguration = h.running.application.services.config.load(h.repo);
      await h.restart(() => {
        h.environment.EXPERIMENTAL_IMPROVEMENTS = '0';
      });
      // A daemon-level opt-out stops experimentation, not already approved managed config.
      expect(h.running.application.services.config.load(h.repo)).toEqual(acceptedConfiguration);
      expect(decisionStates(h)).toEqual(terminal);
      expect(readFileSync(sourceFile)).toEqual(sourceBytes);
      await expect(
        h.call('improvement_decision_history', {
          repository: h.repo,
          proposalId: proposal.id,
        }),
      ).rejects.toThrow('Improvements are disabled');
      await expect(
        h.call('improvement_decision_pending', {
          confirmationId: previouslyIssued.confirmationId,
        }),
      ).rejects.toThrow('Improvements are disabled');
      await expect(h.call('improvement_decision_confirm', previouslyIssued)).rejects.toThrow(
        'Improvements are disabled',
      );
      await h.restart(() => {
        h.environment.EXPERIMENTAL_IMPROVEMENTS = '1';
      });
      for (let pass = 0; pass < 3; pass++)
        await h.running.application.services.improvements.discovery.tick();
      expect(decisionStates(h)).toEqual(terminal);
      expect(agents.improvementAnalyzer.analyze).toHaveBeenCalledTimes(1);
      expect(agents.improvementGenerator.generate).toHaveBeenCalledTimes(1);
      expect(
        h.running.application.database
          .prepare('SELECT COUNT(*) AS n FROM runs WHERE probe_of IS NOT NULL')
          .get(),
      ).toEqual({ n: 12 });
      if (action === 'reject') {
        // The one-second cooldown has elapsed during the twelve probes. New ordinary roots,
        // not a timer or rewording of old evidence, are necessary to reopen analysis.
        for (const scope of ['global', 'project'] as const) {
          const address = scope === 'global' ? { scope } : { scope, repository: h.repo };
          const before = (await h.call(
            'improvement_settings_get',
            address,
          )) as ImprovementSettingsView;
          expect(
            await h.call('improvement_settings_set', {
              ...address,
              expectedRevision: before.revision,
              patch: { mode: 'proposals' },
            }),
          ).toMatchObject({ ok: true });
        }
        await ordinarySources(h, 1);
        await h.running.application.services.improvements.discovery.tick();
        expect(agents.improvementAnalyzer.analyze).toHaveBeenCalledTimes(1);
        await ordinarySources(h, 1);
        await until(
          'a full fresh independent threshold to reopen analysis',
          () => agents.improvementAnalyzer.analyze.mock.calls.length === 2,
          30_000,
        );
        await until(
          'the fresh hypothesis',
          () => decisionStates(h).some((state) => state.stage === 'hypothesis'),
          30_000,
        );
        expect(agents.improvementGenerator.generate).toHaveBeenCalledTimes(1);
        const reset = await panelCommand(h, {
          repository: h.repo,
          decisionId: receipt.id,
          action: 'reset',
          expectedRevision: receipt.expectedRevision,
          previewDigest: receipt.previewDigest,
          requestId: 'lifecycle-reset',
        });
        expect(reset.action).toBe('reset');
        await h.restart();
        expect(
          await h.call('improvement_decision_history', {
            repository: h.repo,
            proposalId: proposal.id,
          }),
        ).toEqual([receipt, reset]);
        expect(agents.improvementGenerator.generate).toHaveBeenCalledTimes(1);
      }
    },
    process.env.AIP_IMPROVEMENTS_BROWSER === '1' ? 300_000 : 120_000,
  );
});
