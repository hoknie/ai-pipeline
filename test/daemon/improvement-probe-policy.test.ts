import { afterEach, describe, expect, it, vi } from 'vitest';
import { probeAdmissionPolicy } from '../../src/app/improvements/probe-policy.ts';
import { improvementAdmission } from '../../src/app/improvements/admission.ts';
import type {
  ImprovementSettingsView,
  ProbeView,
} from '../../src/presentation/ipc/contract/index.ts';
import { harness, startRun, until, PIPELINE_CONFIG, type Harness } from './harness.ts';

let current: Harness | null = null;
afterEach(async () => {
  await current?.close();
  current = null;
});

describe('server-owned improvement probe ceilings', () => {
  it('reconciles legacy active completed probes on restart without refunding window spending', async () => {
    const h = (current = await harness(undefined, { EXPERIMENTAL_IMPROVEMENTS: '1' }));
    const source = await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Source', task: 'test' }],
      autoDeliver: false,
    });
    await h.waitFor(source.runId, (view) => view.finished);
    const published = h.running.application.services;
    expect(published.runs).not.toHaveProperty('admissions');
    expect(published.runs).not.toHaveProperty('reserveProbe');
    // Keep the mode off but authorize this change kind, so the refusal exercises mode
    // enforcement rather than an earlier missing-change permission check.
    for (const scope of ['global', 'project'] as const) {
      const address = scope === 'global' ? { scope } : { scope, repository: h.repo };
      const before = (await h.call('improvement_settings_get', address)) as ImprovementSettingsView;
      expect(
        await h.call('improvement_settings_set', {
          ...address,
          expectedRevision: before.revision,
          patch: { changes: ['additional_prompt'] },
        }),
      ).toMatchObject({ ok: true });
    }
    const disabled = published.config.resolveImprovementPolicy(h.repo, 'feature');
    expect(disabled.mode).toBe('off');
    expect(disabled.changes).toContain('additional_prompt');
    expect(
      await published.improvements.admission.reserve({
        operationId: 'disabled-automatic',
        improvementId: 'i',
        repository: h.repo,
        pipeline: 'feature',
        policyRevision: disabled.revision,
        rootRunId: source.runId,
        planFingerprint: 'plan',
        changeKind: 'additional_prompt',
        runs: 1,
        ...{ now: 0 },
      }),
    ).toEqual({ admitted: false, reason: { code: 'global_disabled' } });
    expect(
      h.running.application.database.prepare('SELECT COUNT(*) AS n FROM probe_admissions').get(),
    ).toEqual({ n: 0 });
    const settings = (await h.call('improvement_settings_get', {
      scope: 'global',
    })) as ImprovementSettingsView;
    await h.call('improvement_settings_set', {
      scope: 'global',
      expectedRevision: settings.revision,
      patch: { probes: { concurrency: 1 } },
    });
    const first = (await h.call('run_probe', { runId: source.runId })) as { runId: string };
    await h.waitFor(first.runId, (view) => view.finished);
    h.running.application.database.prepare('UPDATE probe_admissions SET active = 1').run();
    await h.restart();
    const db = h.running.application.database;
    expect(db.prepare('SELECT active, runs FROM probe_admissions').all()).toEqual([
      { active: 0, runs: 1 },
    ]);
    await h.call('run_probe', { runId: source.runId });
    expect(db.prepare('SELECT SUM(runs) AS used FROM probe_admissions').get()).toEqual({ used: 2 });
  });

  it('blocks both assembled manual production paths before creating probes when project quota is zero', async () => {
    const h = (current = await harness(
      `${PIPELINE_CONFIG}      variants:
        base: { steps: { code: { model: sonnet } } }
        strong: { steps: { code: { model: opus } } }
`,
      { EXPERIMENTAL_IMPROVEMENTS: '1' },
    ));
    const source = await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Source', task: 'test' }],
      autoDeliver: false,
    });
    await h.waitFor(source.runId, (view) => view.finished);
    const settings = (await h.call('improvement_settings_get', {
      scope: 'project',
      repository: h.repo,
    })) as ImprovementSettingsView;
    await h.call('improvement_settings_set', {
      scope: 'project',
      repository: h.repo,
      expectedRevision: settings.revision,
      patch: { probes: { per_window: 0 } },
    });
    await expect(h.call('run_probe', { runId: source.runId })).rejects.toThrow('project_window');
    await expect(
      h.call('run_contrast', {
        runId: source.runId,
        candidates: ['base', 'strong'],
        repetitions: 1,
        maxRuns: 2,
      }),
    ).rejects.toThrow('project_window');
    const db = h.running.application.database;
    expect(db.prepare('SELECT COUNT(*) AS n FROM runs WHERE probe_of IS NOT NULL').get()).toEqual({
      n: 0,
    });
    expect(db.prepare('SELECT COUNT(*) AS n FROM probe_admissions').get()).toEqual({ n: 0 });
  });

  it.each([
    'uncontested',
    'race',
    'ordinary-id-collision',
    'contrast-member-id-collision',
  ] as const)('assembles automatic admission: %s', async (scenario) => {
    const h = (current = await harness(
      `${PIPELINE_CONFIG}      variants:
        base: { steps: { code: { model: sonnet } } }
        strong: { steps: { code: { model: opus } } }
`,
      { EXPERIMENTAL_IMPROVEMENTS: '1' },
    ));
    const source = await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Source', task: 'test' }],
      autoDeliver: false,
    });
    await h.waitFor(source.runId, (view) => view.finished);
    const budget = { cost: 10, tokens: 1000, per_attempt_cost: 1, per_attempt_tokens: 100 };
    for (const scope of ['global', 'project'] as const) {
      const selection = scope === 'global' ? { scope } : { scope, repository: h.repo };
      const settings = (await h.call(
        'improvement_settings_get',
        selection,
      )) as ImprovementSettingsView;
      expect(
        await h.call('improvement_settings_set', {
          ...selection,
          expectedRevision: settings.revision,
          patch: {
            mode: 'automatic_probes',
            projects: [h.repo],
            pipelines: ['feature'],
            changes: ['additional_prompt'],
            agent: 'claude',
            model: 'sonnet',
            analysis: budget,
            generation: budget,
            probes: {
              per_window: scenario.endsWith('id-collision') || scenario === 'race' ? 12 : 1,
              concurrency: 1,
            },
          },
        }),
      ).toMatchObject({ ok: true });
    }
    const services = h.running.application.services;
    const available = await services.improvementAvailability(h.repo);
    const policy = services.config.resolveImprovementPolicy(h.repo, 'feature', available);
    expect(policy.unavailableReason).toBeNull();
    const beforeAdmission = Date.now();
    const request = {
      operationId: scenario === 'ordinary-id-collision' ? source.runId : 'automatic-last',
      improvementId: 'i',
      repository: h.repo,
      pipeline: 'feature',
      policyRevision: policy.revision,
      rootRunId: source.runId,
      planFingerprint: 'whole-plan',
      changeKind: 'additional_prompt' as const,
      runs: scenario === 'race' ? 12 : 1,
      ...{ now: 0 },
    };
    if (scenario === 'contrast-member-id-collision') {
      const contrast = (await h.call('run_contrast', {
        runId: source.runId,
        candidates: ['base', 'strong'],
        repetitions: 1,
        maxRuns: 2,
      })) as ProbeView;
      for (const run of contrast.experiment.runs) {
        await h.waitFor(run.runId, (view) => view.finished);
      }
      await until('completed contrast releases its admission', () => {
        const row = h.running.application.database
          .prepare('SELECT active FROM probe_admissions WHERE id = ?')
          .get(contrast.experiment.id) as { active: number };
        return row.active === 0;
      });
      request.operationId = contrast.experiment.runs[0]!.runId;
    }
    if (scenario.endsWith('id-collision')) {
      await expect(services.improvements.admission.reserve(request)).rejects.toThrow(
        /admission id belongs to an existing run/,
      );
      request.operationId = 'fresh-automatic';
    }
    if (scenario !== 'race') {
      expect(await services.improvements.admission.reserve(request)).toMatchObject({
        admitted: true,
      });
      const row = h.running.application.database
        .prepare('SELECT admitted_at, active FROM probe_admissions WHERE id = ?')
        .get(request.operationId) as { admitted_at: number; active: number };
      expect(row.admitted_at).toBeGreaterThanOrEqual(beforeAdmission);
      expect(row.active).toBe(1);
      if (scenario.endsWith('id-collision')) {
        expect(
          await services.improvements.admission.reserve({ ...request, operationId: 'next' }),
        ).toMatchObject({ admitted: false });
        expect(
          h.running.application.database
            .prepare('SELECT active FROM probe_admissions WHERE active = 1')
            .all(),
        ).toEqual([{ active: 1 }]);
        await h.restart();
        expect(
          await h.running.application.services.improvements.admission.reserve({
            ...request,
            operationId: 'after-restart',
          }),
        ).toMatchObject({ admitted: false });
      }
      return;
    }
    const [automatic, manual] = await Promise.allSettled([
      services.improvements.admission.reserve(request),
      h.call('run_probe', { runId: source.runId }),
    ]);
    expect(automatic.status).toBe('fulfilled');
    const admitted = automatic.status === 'fulfilled' && automatic.value.admitted;
    expect(Number(admitted) + Number(manual.status === 'fulfilled')).toBe(1);
    expect(
      h.running.application.database.prepare('SELECT operation, runs FROM probe_admissions').all(),
    ).toEqual([{ operation: admitted ? 'automatic' : 'manual', runs: admitted ? 12 : 1 }]);
    expect(
      h.running.application.database
        .prepare('SELECT COUNT(*) AS n FROM runs WHERE probe_of IS NOT NULL')
        .get(),
    ).toEqual({ n: admitted ? 0 : 1 });
  });

  it('refuses an unknown or foreign actual root before checking policy or reserving', async () => {
    const reserve = vi.fn();
    const resolve = vi.fn(() => {
      throw new Error('must not resolve policy');
    });
    const dependencies = {
      config: { resolveImprovementPolicy: resolve },
      reserve,
      now: () => 1,
      availability: () => () => true,
      runs: {
        states: {
          lookup: (id: string) =>
            id === 'child'
              ? { run: { id, repository: '/allowed', pipeline: 'feature', probeOf: 'foreign' } }
              : id === 'foreign'
                ? { run: { id, repository: '/secret', pipeline: 'feature', probeOf: null } }
                : undefined,
        },
      },
    } as unknown as Parameters<typeof improvementAdmission>[0];
    const port = improvementAdmission(dependencies);
    const request = {
      repository: '/allowed',
      pipeline: 'feature',
      improvementId: 'i',
      operationId: 'op',
      policyRevision: 'v',
      rootRunId: 'child',
      planFingerprint: 'f',
      runs: 2,
    };
    expect(await port.reserve(request)).toEqual({
      admitted: false,
      reason: { code: 'scope_mismatch' },
    });
    expect(await port.reserve({ ...request, rootRunId: 'missing' })).toEqual({
      admitted: false,
      reason: { code: 'unknown_root' },
    });
    expect(reserve).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('does not require automation opt-in for B.3, and does not multiply the shared quota by project', async () => {
    const h = (current = await harness(undefined, { EXPERIMENTAL_IMPROVEMENTS: '1' }));
    h.running.application.services.registry.remember(h.repo);
    const config = h.running.application.services.config;
    expect(probeAdmissionPolicy(config, h.repo)).toEqual({
      globalWindowRuns: 24,
      projectWindowRuns: 24,
      rootRuns: 12,
      planRuns: 12,
    });
    const global = (await h.call('improvement_settings_get', {
      scope: 'global',
    })) as ImprovementSettingsView;
    expect(
      await h.call('improvement_settings_set', {
        scope: 'global',
        expectedRevision: global.revision,
        patch: { probes: { per_window: 20, per_root: 10, per_experiment: 8, concurrency: 3 } },
      }),
    ).toMatchObject({ ok: true });
    const project = (await h.call('improvement_settings_get', {
      scope: 'project',
      repository: h.repo,
    })) as ImprovementSettingsView;
    expect(
      await h.call('improvement_settings_set', {
        scope: 'project',
        repository: h.repo,
        expectedRevision: project.revision,
        patch: { probes: { per_window: 2, per_root: 4, per_experiment: 3, concurrency: 1 } },
      }),
    ).toMatchObject({ ok: true });
    expect(probeAdmissionPolicy(config, h.repo)).toEqual({
      globalWindowRuns: 20,
      projectWindowRuns: 2,
      rootRuns: 4,
      planRuns: 3,
      globalConcurrency: 3,
      projectConcurrency: 1,
    });
    expect(probeAdmissionPolicy(config, null)).toEqual({
      globalWindowRuns: 20,
      projectWindowRuns: 20,
      rootRuns: 10,
      planRuns: 8,
      globalConcurrency: 3,
    });
  });
});
