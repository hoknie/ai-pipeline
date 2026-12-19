import { input, revision } from '../feature/runs/unit-plan.helpers.ts';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import type { RunCreated } from '../../src/presentation/ipc/contract/index.ts';
import { writeConfigDirectory } from '../fixtures/config.ts';
import { managedTemplate, withManagedTemplate } from '../fixtures/managed-template.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { harness, startRun, until, type Harness } from './harness.ts';
import { chainConfig, current, heldStep } from './unit-plan-chain.helpers.ts';
import { agentCalls } from './implementation-continuation-helpers.ts';

const request = (h: Harness, task: string) => ({ repository: h.repo, pipeline: 'feature', task });
const states = (h: Harness) => h.running.application.services.runs.states;
const items = (h: Harness) => h.running.application.services.queue.store.of(h.repo).items;
const refs = (h: Harness) =>
  execFileSync('git', ['for-each-ref', 'refs/aip/'], { cwd: h.repo, encoding: 'utf8' });

const pinned =
  withManagedTemplate(chainConfig).replace(
    'runtime: opencode, model: anthropic/sonnet',
    'runtime_chain: managed-writers',
  ) +
  `  default_provider: other
  providers:
    primary: { name: Primary, access: [{ kind: cli, runtime: claude }] }
    other: { name: Other, access: [{ kind: cli, runtime: claude }] }
  chains:
    managed-writers:
      name: Managed writers
      mode: by_provider
      runtimes: [{ provider: primary, runtime: claude, model: sonnet }]
`;

async function startQueued(h: Harness, task: string) {
  const item = items(h).find((entry) => entry.task === task)!;
  const created = (await h.call('queue_run_now', {
    repository: h.repo,
    item: item.id,
  })) as RunCreated;
  return states(h).get(created.runId).run;
}

async function explicitPlannerReplacement(route: 'direct' | 'chain') {
  const target = route === 'direct' ? 'runtime: claude, model: sonnet' : 'runtime_chain: planners';
  const source =
    chainConfig
      .replace(
        '    feature:\n',
        `    feature:\n      variants:\n        ${route}: { steps: { plan: { ${target} } } }\n`,
      )
      .replace(
        'permissions: read, name: Planner,',
        'permissions: read, name: Planner, runtime: opencode,',
      ) +
    (route === 'chain'
      ? `  chains:
    planners:
      name: Planners
      mode: on_error
      runtimes: [{ runtime: claude, model: sonnet }]
`
      : '');
  const { h } = await executionFixture(source, null, {
    environment: { AIP_CLAUDE_BIN: undefined },
  });
  try {
    const directory = join(h.environment.XDG_CONFIG_HOME!, 'aip');
    mkdirSync(directory, { recursive: true });
    const settings = (enabled: boolean) =>
      writeFileSync(
        join(directory, 'settings.yaml'),
        `runtimes:\n  claude:\n    enabled: ${enabled}\n    command: ${join(import.meta.dirname, '..', 'fakes', 'claude')}\n`,
      );
    settings(false);
    h.script({ plan: [0, 1].map((n) => ({ waitFor: h.gate(`plan-${n}`), noReport: true })) });
    const { runId } = await startRun(h, {
      ...request(h, 'Change the planner runtime'),
      unitPlan: { v: 1, stepId: 'code' },
      implementationContinuation: input().implementationContinuation,
    });
    await heldStep(h, runId, 'plan', 0);
    const { state, group, attempt } = current(h, runId);
    expect(attempt.runtime).toBe('opencode');
    expect(state.run.config.runtimes.claude.enabled).toBe(false);
    expect(
      state.run.config.pipelines[0]!.steps.find((step) => step.id === 'code')
        ?.managedImplementation,
    ).toBeUndefined();
    const before = structuredClone(state);
    const change = () => h.call('run_variant', { runId, variant: route });
    await expect(change()).rejects.toThrow(/compatible runtime route|unavailable|disabled/i);
    expect(state).toEqual(before);
    expect(agentCalls(h).filter((call) => call.step === 'plan')).toHaveLength(1);
    settings(true);
    await change();
    const replacement = await heldStep(h, runId, 'plan', 1);
    expect(attempt).toMatchObject({ status: 'cancelled', reason: { kind: 'variant' } });
    expect(current(h, runId).attempt).toMatchObject({
      seq: attempt.seq + 1,
      runtime: 'claude',
      status: 'running',
    });
    expect(state.run.config.runtimes.claude.enabled).toBe(false);
    const plan = revision(state);
    await h.call('report', {
      token: replacement.workerToken,
      verdict: 'done',
      summary: 'Replacement plan',
      plan,
    });
    h.open('plan-1');
    await until(
      'replacement installed the explicit plan',
      () => group.unitPlan?.revision.revision === plan.revision,
    );
    expect(group.unitPlan?.revision).toEqual(plan);
  } finally {
    await h.close();
  }
}

describe('managed templates at the real queue boundary', () => {
  it(
    'P9-53: explicit unitPlan rejects disabled planner before switching',
    () => explicitPlannerReplacement('direct'),
    30_000,
  );
  it(
    'P9-53: explicit unitPlan chain rejects disabled planner before switching',
    () => explicitPlannerReplacement('chain'),
    30_000,
  );

  it('P9-35: leaves the planner running until its direct replacement runtime can actually start', async () => {
    const source = withManagedTemplate(chainConfig)
      .replace(
        '        inherit: {}',
        '        direct: { steps: { plan: { runtime: claude, model: sonnet } } }',
      )
      .replace(
        'permissions: read, name: Planner,',
        'permissions: read, name: Planner, runtime: opencode,',
      );
    const { h } = await executionFixture(source, null, {
      environment: { AIP_CLAUDE_BIN: undefined },
    });
    try {
      const directory = join(h.environment.XDG_CONFIG_HOME!, 'aip');
      mkdirSync(directory, { recursive: true });
      const settings = (enabled: boolean) =>
        writeFileSync(
          join(directory, 'settings.yaml'),
          `runtimes:\n  claude:\n    enabled: ${enabled}\n    command: ${join(import.meta.dirname, '..', 'fakes', 'claude')}\n`,
        );
      settings(false);
      h.script({ plan: [0, 1].map((n) => ({ waitFor: h.gate(`plan-${n}`), noReport: true })) });
      const { runId } = await startRun(h, request(h, 'Change the planner runtime'));
      await heldStep(h, runId, 'plan', 0);
      const { state, attempt } = current(h, runId);
      expect(attempt.runtime).toBe('opencode');
      expect(state.run.config.runtimes.claude.enabled).toBe(false);
      const before = structuredClone(state);
      const change = () => h.call('run_variant', { runId, variant: 'direct' });
      await expect(change()).rejects.toThrow(/compatible runtime route/);
      expect(state).toEqual(before);
      expect(agentCalls(h).filter((call) => call.step === 'plan')).toHaveLength(1);
      settings(true);
      await change();
      await heldStep(h, runId, 'plan', 1);
      expect(attempt).toMatchObject({ status: 'cancelled', reason: { kind: 'variant' } });
      expect(current(h, runId).attempt).toMatchObject({ runtime: 'claude', status: 'running' });
      expect(state.run.config.runtimes.claude.enabled).toBe(false);
    } finally {
      await h.close();
    }
  }, 30_000);
  it('P9-08: rejects a renamed frozen recovery route before launching a queued run', async () => {
    const original = withManagedTemplate(chainConfig);
    const { h } = await executionFixture(original);
    try {
      const task = 'Frozen recovery';
      await h.call('queue_add', { ...request(h, task), postponed: true });
      const queued = structuredClone(items(h));
      expect(queued[0]?.managedTemplate?.onReject.review?.recoveryStep).toBe('plan');
      const originalRefs = refs(h);
      await h.restart(() =>
        writeConfigDirectory(
          h.repo,
          original
            .replace('id: plan,', 'id: replan,')
            .replace('recovery_step: plan', 'recovery_step: replan'),
        ),
      );
      await expect(startQueued(h, task)).rejects.toThrow(
        'managed_implementation: queued recovery step is missing or changed',
      );
      expect(states(h).all()).toHaveLength(0);
      expect(refs(h)).toBe(originalRefs);
      expect(items(h)).toEqual(queued);
    } finally {
      await h.close();
    }
  }, 30_000);

  it('persists the effective opt-in and leaves older work and explicit off alone', async () => {
    const { h } = await executionFixture(chainConfig);
    try {
      h.script({
        plan: Array.from({ length: 5 }, () => ({
          waitFor: h.gate('hold-planner'),
          noReport: true,
        })),
      });
      const old = await startRun(h, request(h, 'Old run'));
      const oldPolicy = () => {
        const run = states(h).get(old.runId).run;
        return JSON.stringify([
          run.unitPlan,
          run.implementationContinuation,
          run.verificationPolicy,
          run.unitEscalation,
        ]);
      };
      const before = oldPolicy();
      await h.call('queue_add', { ...request(h, 'Old queue item'), postponed: true });
      await h.restart(() => writeConfigDirectory(h.repo, withManagedTemplate(chainConfig)));
      await h.call('queue_add', {
        ...request(h, 'Managed queue item'),
        variant: 'inherit',
        postponed: true,
      });
      await h.call('queue_add', {
        ...request(h, 'Explicit off'),
        variant: 'legacy',
        postponed: true,
      });
      const queued = structuredClone(items(h));
      expect(
        queued.find((item) => item.task === 'Managed queue item')?.managedTemplate?.template,
      ).toEqual(managedTemplate);
      const changed = {
        ...managedTemplate,
        criteria: ['Changed criteria'],
        limits: { ...managedTemplate.limits, unitTokens: 9000 },
      };
      await h.restart(() =>
        writeConfigDirectory(
          h.repo,
          withManagedTemplate(chainConfig.replace('catalog-1', 'catalog-2'), changed),
        ),
      );
      expect(items(h)).toEqual(queued);
      expect(oldPolicy()).toBe(before);
      expect((await startQueued(h, 'Old queue item')).unitPlan).toBeFalsy();
      expect((await startQueued(h, 'Explicit off')).unitPlan).toBeFalsy();
      const run = await startQueued(h, 'Managed queue item');
      expect(run.unitPlan).toEqual({ v: 1, stepId: 'code' });
      expect(run.implementationContinuation).toMatchObject(managedTemplate.limits);
      expect(JSON.stringify(run.verificationPolicy)).toContain('catalog-1');
      expect(run.config.pipelines[0]!.steps[0]!.additionalPrompt).toContain(
        managedTemplate.criteria[0],
      );
    } finally {
      await h.close();
    }
  }, 30_000);

  it('rejects an unsupported final before persisting a managed task', async () => {
    const h = await harness(withManagedTemplate(chainConfig));
    try {
      const before = refs(h);
      for (const method of ['run', 'queue_add'] as const)
        await expect(h.call(method, request(h, 'Unavailable'))).rejects.toThrow(/capability gap/);
      expect(items(h)).toHaveLength(0);
      expect(refs(h)).toEqual(before);
    } finally {
      await h.close();
    }
  });
  it('rejects conflicts and skips before writing queues, runs or refs', async () => {
    const h = await harness(withManagedTemplate(chainConfig));
    try {
      const originalRefs = refs(h);
      for (const method of ['run', 'queue_add'] as const) {
        await expect(
          h.call(method, { ...request(h, 'Conflicting'), unitPlan: { v: 1, stepId: 'code' } }),
        ).rejects.toThrow(/conflicts/);
        await expect(
          h.call(method, { ...request(h, 'Skipped'), skip: ['review'] }),
        ).rejects.toThrow(/managed_implementation/);
        expect(items(h)).toEqual([]);
        expect(states(h).all()).toHaveLength(0);
        expect(refs(h)).toBe(originalRefs);
      }
    } finally {
      await h.close();
    }
  }, 30_000);

  it('does not fall back to a different provider when the pinned route is missing', async () => {
    const { h } = await executionFixture(pinned);
    try {
      const originalRefs = refs(h);
      for (const method of ['run', 'queue_add'] as const) {
        await expect(h.call(method, request(h, 'Pinned'))).rejects.toThrow(
          /no route for provider other/,
        );
      }
      expect(items(h)).toEqual([]);
      expect(states(h).all()).toHaveLength(0);
      expect(refs(h)).toBe(originalRefs);
      await h.call('queue_add', {
        ...request(h, 'Matching provider'),
        provider: 'primary',
        postponed: true,
      });
      expect(items(h)[0]?.managedTemplate?.step).toBe('code');
    } finally {
      await h.close();
    }
  }, 30_000);
});
