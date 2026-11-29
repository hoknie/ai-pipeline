import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ConfigService,
  configFromFiles,
  improvementSettingsSchema,
  resolveImprovementPolicy,
} from '../../../src/feature/swarm-config/services/index.ts';
import type { ImprovementSettings } from '../../../src/feature/swarm-config/types/index.ts';
import {
  improvementPatchSchema,
  improvementSettingsViewSchema,
} from '../../../src/presentation/ipc/contract/improvements/settings.ts';

const scope = { level: 'project' as const, repository: '/project', pipeline: 'build' };
const budget = {
  cost: 10,
  tokens: 1000,
  per_attempt_cost: 1,
  per_attempt_tokens: 100,
  attempts: 2,
  timeout: 30,
  concurrency: 2,
};
const global: ImprovementSettings = {
  mode: 'automatic_probes',
  projects: ['/project'],
  pipelines: ['build', 'test'],
  changes: ['additional_prompt'],
  agent: 'claude',
  model: 'sonnet',
  analysis: budget,
  generation: budget,
};
const project: ImprovementSettings = { mode: 'automatic_probes' };
const resolve = (g = global, p = project) => resolveImprovementPolicy(g, p, scope, () => true);

describe('improvement policy', () => {
  it('inherits an explicit global probe concurrency unless the project narrows it', () => {
    const shared = { ...global, probes: { concurrency: 4 } };
    expect(resolve(shared).limits.probes.concurrency).toBe(4);
    expect(
      resolve(shared, { ...project, probes: { concurrency: 2 } }).limits.probes.concurrency,
    ).toBe(2);
    expect(
      resolve(shared, { ...project, probes: { concurrency: 8 } }).limits.probes.concurrency,
    ).toBe(4);
  });

  it('normalizes YAML and IPC text identically without permitting whitespace-only pipelines', () => {
    const input = { pipelines: [' build '], projects: [' /project '], model: ' sonnet ' };
    expect(improvementSettingsSchema.parse(input)).toEqual(improvementPatchSchema.parse(input));
    expect(resolve({ ...global, pipelines: [' build '] }).pipelines).toEqual(['build']);
    expect(improvementSettingsSchema.safeParse({ pipelines: ['  '] }).success).toBe(false);
    expect(improvementPatchSchema.safeParse({ pipelines: ['  '] }).success).toBe(false);
  });

  it('attributes selection resets to the project rather than an ignored global model', () => {
    const changed = resolve({ ...global, provider: 'shared' }, { ...project, agent: 'opencode' });
    expect(changed.provider).toBeNull();
    expect(changed.model).toBeNull();
    expect(changed.origins.provider).toEqual(['project']);
    expect(changed.origins.model).toEqual(['project']);
    const provider = resolve(global, { ...project, provider: 'another' });
    expect(provider.model).toBeNull();
    expect(provider.origins.model).toEqual(['project']);
  });

  it('never treats the global config directory itself as project consent', () => {
    const root = mkdtempSync(join(tmpdir(), 'aip-policy-self-'));
    const config = new ConfigService({ environment: { XDG_CONFIG_HOME: root, HOME: root } });
    const paths = config.pathsOf(root);
    expect(paths.project.directory).toBe(paths.global.directory);
    mkdirSync(paths.global.directory, { recursive: true });
    writeFileSync(
      join(paths.global.directory, 'settings.yaml'),
      `improvements: ${JSON.stringify({ ...global, projects: [root] })}\n`,
    );
    const result = config.improvementSettings({ level: 'project', repository: root }, () => true);
    expect(result.project).toEqual({});
    expect(result.effective.mode).toBe('off');
    expect(result.reason?.code).toBe('project_consent_required');
  });

  it('normalizes saved YAML pipelines before resolution and IPC response parsing', () => {
    const root = mkdtempSync(join(tmpdir(), 'aip-policy-text-'));
    const repository = join(root, 'repo');
    const config = new ConfigService({ environment: { XDG_CONFIG_HOME: root, HOME: root } });
    const paths = config.pathsOf(repository);
    mkdirSync(paths.global.directory, { recursive: true });
    mkdirSync(paths.project.directory, { recursive: true });
    writeFileSync(
      join(paths.global.directory, 'settings.yaml'),
      `improvements: ${JSON.stringify({ ...global, projects: [repository], pipelines: [' build '] })}\n`,
    );
    writeFileSync(
      join(paths.project.directory, 'settings.yaml'),
      'improvements: {mode: proposals, pipelines: [" build "]}\n',
    );
    const saved = config.improvementSettings(
      { level: 'project', repository, pipeline: 'build' },
      () => true,
    );
    expect(saved.effective.mode).toBe('proposals');
    expect(saved.raw.pipelines).toEqual(['build']);
    expect(saved.global.pipelines).toEqual(['build']);
    expect(saved.effective.pipelines).toEqual(['build']);
    expect(improvementSettingsViewSchema.parse(saved)).toEqual(saved);
  });

  it.each([
    [{}, {}, 'off', 'global_disabled'],
    [global, { model: 'sonnet' }, 'off', 'project_consent_required'],
    [{ ...global, mode: 'off' }, project, 'off', 'global_disabled'],
    [{ ...global, mode: 'proposals' }, project, 'proposals', null],
    [global, { mode: 'proposals' }, 'proposals', null],
    [global, project, 'automatic_probes', null],
    [{ ...global, pipelines: [] }, project, 'off', 'pipeline_excluded'],
    [{ ...global, projects: [] }, project, 'off', 'project_excluded'],
    [global, { ...project, changes: [] }, 'off', 'changes_excluded'],
    [global, { ...project, analysis: { cost: 0 } }, 'off', 'budget_exhausted'],
    [global, { ...project, probes: { per_window: 0 } }, 'off', 'probe_limit_exhausted'],
  ] as const)('resolves permission and blocking reason %#', (g, p, mode, reason) => {
    const result = resolve(g as ImprovementSettings, p as ImprovementSettings);
    expect(result.mode).toBe(mode);
    expect(result.unavailableReason?.code ?? null).toBe(reason);
  });

  it('narrows allowlists, budgets and frequency and explains each source', () => {
    const result = resolve(
      { ...global, min_roots: 3, cooldown: 100, history_window: 200 },
      {
        ...project,
        pipelines: ['build', 'other'],
        projects: ['/project', '/other'],
        min_roots: 4,
        cooldown: 20,
        history_window: 300,
        analysis: { tokens: 800, cost: 99 },
        probes: { per_root: 99 },
      },
    );
    expect(result.pipelines).toEqual(['build']);
    expect(result.projects).toEqual(['/project']);
    expect(result.limits.analysis.tokens).toBe(800);
    expect(result.limits.analysis.cost).toBe(10);
    expect(result.limits.probes.per_root).toBe(12);
    expect(result.min_roots).toBe(4);
    expect(result.cooldown).toBe(100);
    expect(result.history_window).toBe(200);
    expect(result.origins['analysis.tokens']).toEqual(['global', 'project']);
    expect(result.origins.analysis_period).toEqual(['default']);
    expect(result.origins.agent).toEqual(['global']);
  });

  it('requires an available compatible model selection before admission', () => {
    expect(
      resolveImprovementPolicy(global, project, scope, () => false).unavailableReason?.code,
    ).toBe('model_unavailable');
    expect(resolveImprovementPolicy(global, project, scope).unavailableReason?.code).toBe(
      'model_unavailable',
    );
    const changed = resolve(global, { ...project, agent: 'opencode' });
    expect(changed.model).toBeNull();
    expect(changed.unavailableReason?.code).toBe('model_unavailable');
  });

  it('binds revisions to both sources and exact scope, independent of key order', () => {
    const first = resolve();
    expect(resolve({ ...global }, { mode: 'automatic_probes' }).revision).toBe(first.revision);
    expect(resolve(global, { ...project, min_roots: 3 }).revision).not.toBe(first.revision);
    expect(
      resolveImprovementPolicy(global, project, { ...scope, pipeline: 'test' }).revision,
    ).not.toBe(first.revision);
  });

  it.each([
    { min_roots: 1 },
    { min_roots: 2.5 },
    { cooldown: Infinity },
    { mode: 'on' },
    { changes: ['script'] },
    { analysis: { tokens: -1 } },
    { analysis: { tokens: Number.MAX_SAFE_INTEGER + 1 } },
    { typo: true },
    { analysis: { unknown: 1 } },
  ])('strictly rejects invalid settings %j', (value) => {
    expect(improvementSettingsSchema.safeParse(value).success).toBe(false);
    expect(() =>
      configFromFiles({ settings: `improvements: ${JSON.stringify(value)}\n` }),
    ).toThrow();
  });

  it('fails closed on invalid saved policy instead of falling back to permission', () => {
    const directory = mkdtempSync(join(tmpdir(), 'aip-policy-'));
    const configDirectory = join(directory, 'aip');
    mkdirSync(configDirectory);
    writeFileSync(join(configDirectory, 'settings.yaml'), 'improvements: [invalid]\n');
    const config = new ConfigService({
      environment: { XDG_CONFIG_HOME: directory, HOME: directory },
    });
    const result = config.resolveImprovementPolicy(join(directory, 'project'), 'build');
    expect(result.mode).toBe('off');
    expect(result.unavailableReason?.code).toBe('invalid_policy');
  });

  it('reads raw levels separately, preserving explicit consent and its policy revision', () => {
    const root = mkdtempSync(join(tmpdir(), 'aip-policy-levels-'));
    const repository = join(root, 'repo');
    const config = new ConfigService({ environment: { XDG_CONFIG_HOME: root, HOME: root } });
    const paths = config.pathsOf(repository);
    mkdirSync(paths.global.directory, { recursive: true });
    mkdirSync(paths.project.directory, { recursive: true });
    writeFileSync(
      join(paths.global.directory, 'settings.yaml'),
      `improvements: ${JSON.stringify({ ...global, projects: [repository] })}\n`,
    );
    writeFileSync(
      join(paths.project.directory, 'settings.yaml'),
      'improvements: {model: sonnet}\n',
    );
    const selection = { level: 'project' as const, repository, pipeline: 'build' };
    const first = config.improvementSettings(selection, () => true);
    expect(first.raw).toEqual({ model: 'sonnet' });
    expect(first.reason?.code).toBe('project_consent_required');
    writeFileSync(
      join(paths.project.directory, 'settings.yaml'),
      'improvements: {mode: proposals}\n',
    );
    const next = config.improvementSettings(selection, () => true);
    expect(next.effective.mode).toBe('proposals');
    expect(next.revision).not.toBe(first.revision);
    expect(next.global.mode).toBe('automatic_probes');
    expect(next.project.mode).toBe('proposals');
    expect(next.reason).toBeNull();
    // Ordinary merged config must not hide an invalid shared value beneath a valid project one.
    writeFileSync(join(paths.global.directory, 'settings.yaml'), 'improvements: {min_roots: 1}\n');
    writeFileSync(join(paths.project.directory, 'settings.yaml'), 'improvements: {min_roots: 2}\n');
    expect(() => config.loadSources(repository)).toThrow(/min_roots/);
  });
});
