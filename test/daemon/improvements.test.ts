import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  ImprovementEntity,
  ImprovementEvent,
} from '../../src/feature/improvements/types/index.ts';
import type {
  ImprovementSettingsView,
  ConfigEditResult,
} from '../../src/presentation/ipc/contract/index.ts';
import { request } from '../../src/presentation/ipc/client/index.ts';
import { CODE_ONLY_CONFIG, harness, type Harness } from './harness.ts';
import { copyTemplateRepo } from '../fixtures/template-repo.ts';
import { executableCandidate } from '../feature/improvements/fixtures.ts';
import { buildCandidateSnapshots } from '../../src/feature/improvements/services/generation/snapshots.ts';
import {
  materializeImprovementCandidate,
  parseYaml,
} from '../../src/feature/swarm-config/services/index.ts';

let current: Harness | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  await current?.close();
  current = null;
});

async function settings(h: Harness, scope: 'project' | 'global' = 'project') {
  await h.running.application.services.registry.rootOf(h.repo);
  return (await h.call(
    'improvement_settings_get',
    scope === 'global' ? { scope } : { scope, repository: h.repo },
  )) as ImprovementSettingsView;
}

async function enable(h: Harness) {
  const budget = { cost: 10, tokens: 1000, per_attempt_cost: 1, per_attempt_tokens: 100 };
  for (const scope of ['global', 'project'] as const) {
    const view = await settings(h, scope);
    expect(
      await h.call('improvement_settings_set', {
        ...(scope === 'global' ? { scope } : { scope, repository: h.repo }),
        expectedRevision: view.revision,
        patch: {
          mode: 'automatic_probes',
          projects: [h.repo],
          pipelines: ['feature'],
          changes: ['additional_prompt'],
          agent: 'claude',
          model: 'sonnet',
          analysis: budget,
          generation: budget,
        },
      }),
    ).toMatchObject({ ok: true });
  }
}

async function recordChain(
  h: Harness,
  outcome: 'positive' | 'unsafe' | 'insufficient' = 'positive',
) {
  const policy = (
    (await h.call('improvement_settings_get', {
      scope: 'project',
      repository: h.repo,
      pipeline: 'feature',
    })) as ImprovementSettingsView
  ).effective;
  expect(policy.mode).toBe('automatic_probes');
  const improvements = h.running.application.services.improvements;
  const admission = {
    id: 'i1',
    attempt: 1,
    repository: h.repo,
    pipeline: 'feature',
    fingerprint: 'f',
    upperBound: 1,
    upperBoundTokens: 100,
    guaranteed: true,
    policyRevision: policy.revision,
  };
  await improvements.reserveAgent({ ...admission, stage: 'analysis' });
  await improvements.reserveAgent({ ...admission, stage: 'generation' });
  improvements.agentBudget.finish('i1', 'generation', 1, Date.now(), 0, 0);
  const service = h.running.application.services.improvements.state;
  let revision = 0;
  const entity = (fields: Record<string, unknown>) =>
    ({
      repository: h.repo,
      pipeline: 'feature',
      improvementId: 'i1',
      rev: revision + 1,
      policyRevision: policy.revision,
      sourceVersions: { config: 'v1' },
      sourceRootIds: ['r1', 'r2'],
      ...fields,
    }) as unknown as ImprovementEntity;
  const record = async (event: ImprovementEvent) => {
    await service.record({
      repository: h.repo,
      pipeline: 'feature',
      id: 'i1',
      eventId: `event-${revision}`,
      expectedRevision: revision,
      policyRevision: policy.revision,
      event,
    });
    revision += 1;
  };
  await record({
    type: 'observe',
    entity: entity({
      kind: 'problem',
      id: 'problem',
      patternKey: 'pattern',
      factRefs: ['fact', 'fact2'],
    }) as Extract<ImprovementEntity, { kind: 'problem' }>,
  });
  await record({ type: 'analyze' });
  await record({
    type: 'hypothesize',
    entity: entity({
      kind: 'hypothesis',
      id: 'hypothesis',
      problemId: 'problem',
      expectedSignal: 'passes',
      patternId: 'pattern',
      sourceIds: ['fact', 'fact2'],
      hypothesis: 'Clarify the review instruction before approval',
      target: { pipeline: 'feature', step: 'review', changeKind: 'additional_prompt' },
      predictedSignal: { code: 'review_return', direction: 'decrease' },
    }) as Extract<ImprovementEntity, { kind: 'hypothesis' }>,
  });
  await record({ type: 'generate' });
  const candidate = executableCandidate();
  const materialized = materializeImprovementCandidate({
    tree: parseYaml(
      `swarm:
  specialists:
    reviewer: { name: Reviewer, model: sonnet, permissions: read }
  pipelines:
    feature:
      steps: [{ id: review, specialist: reviewer, human_review: true, additional_prompt: old }]
`,
      'test',
    ),
    pipeline: 'feature',
    step: 'review',
    operation: candidate.provenance.operation,
    skills: [],
    modelAvailable: () => true,
  });
  const snapshots = buildCandidateSnapshots(materialized.baseSnapshot, materialized.resultSnapshot);
  await record({
    type: 'candidate',
    entity: entity({
      kind: 'candidate',
      id: 'candidate',
      hypothesisId: 'hypothesis',
      ...snapshots,
      provenance: {
        ...candidate.provenance,
        target: { pipeline: 'feature', step: 'review', changeKind: 'additional_prompt' },
        evidence: ['fact', 'fact2'],
        expectedSignal: 'passes',
        generator: { ...candidate.provenance.generator, policyRevision: policy.revision },
      },
    }) as Extract<ImprovementEntity, { kind: 'candidate' }>,
  });
  await record({
    type: 'probe',
    entity: entity({
      kind: 'experiment',
      id: 'experiment',
      candidateId: 'candidate',
      sourceRootId: 'r1',
      runExperimentId: 'probe',
      admissionId: 'admission',
    }) as Extract<ImprovementEntity, { kind: 'experiment' }>,
  });
  await record({ type: 'evaluate', outcome, comparisonRef: 'comparison' });
  if (outcome !== 'positive') {
    await record({ type: 'conclude', outcome });
    return admission;
  }
  await record({
    type: 'propose',
    entity: entity({
      kind: 'proposal',
      id: 'proposal',
      experimentId: 'experiment',
      comparisonRef: 'comparison',
      recommendation: 'positive',
    }) as Extract<ImprovementEntity, { kind: 'proposal' }>,
  });
  await record({
    type: 'decide',
    entity: entity({
      kind: 'decision',
      id: 'decision',
      proposalId: 'proposal',
      actor: 'operator',
      outcome: 'accepted',
      at: 1,
      shownDigest: snapshots.resultDigest,
      shownRevision: revision,
    }) as Extract<ImprovementEntity, { kind: 'decision' }>,
  });
  return admission;
}

describe('improvement daemon transport', () => {
  it('distinguishes an unavailable catalog model and a damaged source from valid policy', async () => {
    const h = (current = await harness(undefined, { EXPERIMENTAL_IMPROVEMENTS: '1' }));
    await enable(h);
    const available = await settings(h);
    expect(available.effective.mode).toBe('automatic_probes');
    expect(
      await h.call('improvement_settings_set', {
        scope: 'project',
        repository: h.repo,
        expectedRevision: available.revision,
        patch: { model: 'nonexistent-model' },
      }),
    ).toMatchObject({ ok: true });
    expect((await settings(h)).reason).toMatchObject({ code: 'model_unavailable' });
    const file = join(
      h.running.application.services.config.pathsOf(h.repo).project.directory,
      'settings.yaml',
    );
    writeFileSync(file, 'improvements: { min_roots: broken }\n');
    expect(await settings(h)).toMatchObject({
      revision: '',
      effective: { mode: 'off' },
      reason: { code: 'invalid_policy' },
    });
  });

  it('persists policy and the full chain after restart without execution or spending', async () => {
    const h = (current = await harness(undefined, { EXPERIMENTAL_IMPROVEMENTS: '1' }));
    await enable(h);
    const admission = await recordChain(h);
    // The synthetic chain predates durable probe intents; backfill its terminal metadata first.
    await h.restart();
    const params = { repository: h.repo, id: 'i1' };
    const before = await h.call('improvement_show', params);
    const policy = await settings(h);
    expect(before).toMatchObject({
      state: { stage: 'accepted', entities: expect.any(Array) },
      history: expect.any(Array),
    });
    expect(before).toMatchObject({
      resources: {
        reservations: expect.any(Array),
        usage: {
          analysis: { measured: null, measuredTokens: null, unknown: 1 },
          generation: { measured: 0, measuredTokens: 0, unknown: 0 },
        },
      },
    });
    const counts = () =>
      ['probe_admissions', 'improvement_agent_budgets'].map((table) =>
        h.running.application.database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(),
      );
    const spent = counts();
    await h.restart();
    expect(
      await h.running.application.services.improvements.reserveAgent({
        ...admission,
        stage: 'analysis',
      }),
    ).toMatchObject({ id: 'i1', measured: null, measuredTokens: null });
    expect(await h.call('improvement_show', params)).toEqual(before);
    expect(await settings(h)).toEqual(policy);
    expect(counts()).toEqual(spent);
    expect(await h.call('status', {})).toEqual([]);
    expect(
      await h.call('improvement_list', { repository: h.repo, stage: 'accepted', limit: 1 }),
    ).toMatchObject({ total: 1 });
    const other = join(h.repo, '..', 'other');
    copyTemplateRepo(other, CODE_ONLY_CONFIG);
    await expect(h.call('improvement_list', { repository: other })).rejects.toThrow(
      'unknown repository',
    );
    expect(h.running.application.services.registry.has(other)).toBe(false);
    await h.call('repository_add', { path: other });
    await expect(h.call('improvement_show', { repository: other, id: 'i1' })).rejects.toThrow(
      'Improvement not found',
    );
    expect(await h.call('improvement_list', { repository: other })).toMatchObject({
      items: [],
      total: 0,
    });
    await expect(h.call('improvement_show', { repository: h.repo, id: 'missing' })).rejects.toThrow(
      'Improvement not found',
    );
  });

  it.each(['unsafe', 'insufficient'] as const)(
    'reads a concluded %s history through IPC after restart',
    async (outcome) => {
      const h = (current = await harness(undefined, { EXPERIMENTAL_IMPROVEMENTS: '1' }));
      await enable(h);
      await recordChain(h, outcome);
      await h.restart();
      const params = { repository: h.repo, id: 'i1' };
      const before = await request(h.socket, 'improvement_show', params);
      expect(before).toMatchObject({
        state: { stage: outcome },
        history: expect.arrayContaining([
          expect.objectContaining({ event: { type: 'conclude', outcome } }),
        ]),
      });
      await h.restart();
      expect(await request(h.socket, 'improvement_show', params)).toEqual(before);
      expect(
        await request(h.socket, 'improvement_list', { repository: h.repo, stage: outcome }),
      ).toMatchObject({ total: 1, items: [expect.objectContaining({ stage: outcome })] });
    },
  );

  it('returns conflict without writing and rejects malformed scopes', async () => {
    const h = (current = await harness(undefined, { EXPERIMENTAL_IMPROVEMENTS: '1' }));
    const first = await settings(h);
    expect(
      await h.call('improvement_settings_set', {
        scope: 'project',
        repository: h.repo,
        patch: { mode: 'off' },
        expectedRevision: first.revision,
      }),
    ).toMatchObject({ ok: true });
    const file = join(
      h.running.application.services.config.pathsOf(h.repo).project.directory,
      'settings.yaml',
    );
    const saved = readFileSync(file, 'utf8');
    expect(
      await h.call('improvement_settings_set', {
        scope: 'project',
        repository: h.repo,
        patch: { mode: 'automatic_probes' },
        expectedRevision: first.revision,
      }),
    ).toMatchObject({ ok: false, reason: 'conflict' });
    expect(readFileSync(file, 'utf8')).toBe(saved);
    await expect(
      request(h.socket, 'improvement_settings_get', {
        scope: 'global',
        repository: h.repo,
      } as never),
    ).rejects.toThrow('invalid parameters');
  });

  it('checks viewer, project-only writer and disabled identity in server mode', async () => {
    const h = (current = await harness(undefined, { EXPERIMENTAL_IMPROVEMENTS: '1' }));
    await h.call('repository_add', { path: h.repo });
    const directory = join(String(h.environment.XDG_CONFIG_HOME), 'aip');
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, 'settings.yaml'),
      'server: { enabled: true, public_url: "https://aip.example.com" }\n',
    );
    for (const [method, params] of [
      ['improvement_settings_get', { scope: 'global' }],
      ['improvement_settings_set', { scope: 'global', patch: {}, expectedRevision: 'x' }],
      ['improvement_list', { repository: h.repo }],
      ['improvement_show', { repository: h.repo, id: 'missing' }],
    ] as const) {
      await expect(request(h.socket, method, params)).rejects.toThrow(
        'authenticated user required',
      );
    }
    const user = async (email: string, role: string) => {
      const link = (await h.call('login_link_create', { email })) as { url: string };
      const signed = (await h.call('auth_link_login', {
        code: link.url.split('/auth/link/')[1]!,
      })) as { user: { id: string } };
      await h.call('users_set', { email, attributes: { role: [role] } });
      return signed.user.id;
    };
    const viewer = await user('viewer@example.com', 'viewer');
    const writer = await user('writer@example.com', 'developer');
    const view = (await request(
      h.socket,
      'improvement_settings_get',
      { scope: 'project', repository: h.repo },
      30_000,
      viewer,
    )) as ImprovementSettingsView;
    const params = {
      scope: 'project' as const,
      repository: h.repo,
      patch: { mode: 'off' as const },
      expectedRevision: view.revision,
    };
    await expect(
      request(h.socket, 'improvement_settings_set', params, 30_000, viewer),
    ).rejects.toThrow('config.write');
    expect(
      (await request(
        h.socket,
        'improvement_settings_set',
        params,
        30_000,
        writer,
      )) as ConfigEditResult,
    ).toMatchObject({ ok: true });
    await expect(
      request(
        h.socket,
        'improvement_settings_set',
        { scope: 'global', patch: {}, expectedRevision: 'x' },
        30_000,
        writer,
      ),
    ).rejects.toThrow('config.global.write');
    await expect(
      request(h.socket, 'improvement_list', { repository: h.repo }, 30_000, 'missing-user'),
    ).rejects.toThrow('unknown or disabled user');
  });
});
