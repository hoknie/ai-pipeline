import { afterEach, expect, it, vi } from 'vitest';
import { AgentsService } from '../../src/feature/agents/services/index.ts';
import type { ImprovementSettingsView } from '../../src/presentation/ipc/contract/index.ts';
import { harness, PIPELINE_CONFIG, type Harness } from './harness.ts';

let current: Harness | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  await current?.close();
  current = null;
});

it('refreshes expired discovery before assembled agent reservation without settings GET and fails closed on discovery errors', async () => {
  let time = Date.now();
  const h = (current = await harness(
    PIPELINE_CONFIG,
    { EXPERIMENTAL_IMPROVEMENTS: '1' },
    { now: () => time },
  ));
  await h.call('repository_add', { path: h.repo });
  const budget = { cost: 10, tokens: 1000, per_attempt_cost: 1, per_attempt_tokens: 100 };
  for (const scope of ['global', 'project'] as const) {
    const selection = scope === 'global' ? { scope } : { scope, repository: h.repo };
    const view = (await h.call('improvement_settings_get', selection)) as ImprovementSettingsView;
    expect(
      await h.call('improvement_settings_set', {
        ...selection,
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
  const services = h.running.application.services;
  const available = await services.improvementAvailability(h.repo);
  const policy = services.config.resolveImprovementPolicy(h.repo, 'feature', available);
  expect(policy.unavailableReason).toBeNull();
  const models = vi.spyOn(AgentsService.prototype, 'models');
  const request = {
    id: 'after-ttl',
    repository: h.repo,
    pipeline: 'feature',
    policyRevision: policy.revision,
    stage: 'analysis' as const,
    attempt: 1,
    fingerprint: 'plan',
    upperBound: 1,
    upperBoundTokens: 100,
    guaranteed: true,
  };
  time += 60_000;
  // No settings read or explicit discovery refresh after the TTL expires.
  const reservation = await services.improvements.reserveAgent(request);
  expect(reservation.admittedAt).toBe(time);
  expect(models).toHaveBeenCalledTimes(1);
  services.improvements.agentBudget.finish(request.id, 'analysis', 1, time, 0, 0);
  time += 60_000;
  models.mockRejectedValueOnce(new Error('catalog discovery failed'));
  await expect(
    services.improvements.reserveAgent({ ...request, id: 'offline' }),
  ).rejects.toMatchObject({ code: 'model_unavailable' });
  expect(models).toHaveBeenCalledTimes(2);
  expect(services.improvements.agentBudget.get('offline', 'analysis', 1)).toBeNull();
  expect(services.improvements.agentBudget.reservations(h.repo, 'after-ttl')).toHaveLength(1);
  const command = {
    id: 'state-after-ttl',
    eventId: 'observe-after-ttl',
    expectedRevision: 0,
    repository: h.repo,
    pipeline: 'feature',
    policyRevision: policy.revision,
    event: {
      type: 'observe' as const,
      entity: {
        kind: 'problem' as const,
        id: 'problem',
        improvementId: 'state-after-ttl',
        repository: h.repo,
        pipeline: 'feature',
        rev: 1,
        policyRevision: policy.revision,
        sourceVersions: { config: 'v1' },
        sourceRootIds: ['r1', 'r2'],
        patternKey: 'pattern',
        factRefs: ['fact'],
      },
    },
  };
  time += 60_000;
  // record itself must refresh discovery, not rely on a settings/budget request.
  await expect(services.improvements.state.record(command)).resolves.toMatchObject({
    stage: 'observed',
    rev: 1,
  });
  expect(models).toHaveBeenCalledTimes(3);
  time += 60_000;
  models.mockRejectedValueOnce(new Error('catalog discovery failed'));
  await expect(
    services.improvements.state.record({
      ...command,
      eventId: 'analyze-offline',
      expectedRevision: 1,
      event: { type: 'analyze' },
      intent: { id: 'analyze-offline', kind: 'analysis', payload: {} },
    }),
  ).rejects.toThrow('unavailable');
  expect(models).toHaveBeenCalledTimes(4);
  await expect(services.improvements.state.record(command)).resolves.toMatchObject({ rev: 1 });
  expect(models).toHaveBeenCalledTimes(4);
  expect(services.improvements.state.show({ repository: h.repo, id: command.id }).state.rev).toBe(
    1,
  );
  await expect(
    services.improvements.state.record({
      ...command,
      eventId: 'cancel-offline',
      expectedRevision: 1,
      event: { type: 'cancel', reason: { code: 'operator' } },
    }),
  ).resolves.toMatchObject({ stage: 'cancelled' });
  expect(models).toHaveBeenCalledTimes(4);
});
