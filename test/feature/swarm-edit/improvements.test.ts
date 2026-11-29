import {
  chmodSync,
  linkSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadImprovementSettings } from '../../../src/feature/swarm-config/services/index.ts';
import type {
  ConfigPaths,
  ImprovementSettings,
} from '../../../src/feature/swarm-config/types/index.ts';
import { planImprovements } from '../../../src/feature/swarm-edit/services/improvements/plan.ts';
import { commitEdit } from '../../../src/feature/swarm-edit/repositories/documents.ts';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'aip-edit-policy-'));
  const paths: ConfigPaths = {
    global: { directory: join(root, 'global'), legacy: [] },
    project: { directory: join(root, 'project'), legacy: [] },
  };
  for (const level of ['global', 'project'] as const) {
    mkdirSync(paths[level].directory);
    writeFileSync(
      join(paths[level].directory, 'settings.yaml'),
      '# retained\nmax: 3\nimprovements:\n  mode: off\n  analysis:\n    tokens: 100\n    cost: 5\n',
    );
  }
  const scope = { level: 'project' as const, repository: root };
  const revision = loadImprovementSettings(paths, scope).revision;
  return { paths, scope, revision, file: join(paths.project.directory, 'settings.yaml') };
}

describe('improvement settings edits', () => {
  it.each([
    ['symlink', 'settings.yaml'],
    ['hardlink', 'settings.yaml'],
    ['symlink', 'settings.yml'],
    ['hardlink', 'settings.yml'],
  ])('refuses duplicate file consent and writes through a %s at %s', (kind, name) => {
    const { paths, scope, file } = fixture();
    const shared = join(paths.global.directory, 'settings.yaml');
    writeFileSync(shared, 'improvements: {mode: proposals}\n');
    unlinkSync(file);
    (kind === 'symlink' ? symlinkSync : linkSync)(shared, join(paths.project.directory, name!));
    const view = loadImprovementSettings(paths, scope, () => true);
    expect(view.project).toEqual({});
    expect(view.effective.mode).toBe('off');
    expect(view.reason?.code).toBe('project_consent_required');
    expect(
      planImprovements(paths, {
        scope,
        expectedRevision: view.revision,
        patch: { mode: 'automatic_probes' },
      }),
    ).toMatchObject({ ok: false, reason: 'invalid' });
    expect(readFileSync(shared, 'utf8')).toBe('improvements: {mode: proposals}\n');
  });

  it.each(['analysis', 'generation'] as const)(
    'detaches an anchored %s map without changing its sibling alias',
    (stage) => {
      const { paths, scope, file } = fixture();
      const sibling = stage === 'analysis' ? 'generation' : 'analysis';
      writeFileSync(
        join(paths.global.directory, 'settings.yaml'),
        'improvements:\n  mode: off\n  analysis: {tokens: 100, cost: 5}\n  generation: {tokens: 100, cost: 5}\n',
      );
      writeFileSync(
        file,
        `improvements:\n  mode: off\n  ${stage}: &budget {tokens: 100, cost: 5}\n  ${sibling}: *budget\n`,
      );
      const plan = planImprovements(paths, {
        scope,
        expectedRevision: loadImprovementSettings(paths, scope).revision,
        patch: { [stage]: { cost: 2 } },
      });
      if (!plan.ok) throw new Error('expected valid patch');
      commitEdit(plan);
      const saved = loadImprovementSettings(paths, scope);
      expect(saved.raw[stage]).toEqual({ tokens: 100, cost: 2 });
      expect(saved.raw[sibling]).toEqual({ tokens: 100, cost: 5 });
      expect(saved.effective.limits[stage]).toMatchObject({ tokens: 100, cost: 2 });
      expect(saved.effective.limits[sibling]).toMatchObject({ tokens: 100, cost: 5 });
    },
  );

  it.each(['global', 'project'] as const)(
    'refuses consent and project writes when the %s directory is a symlink to the other source',
    (level) => {
      const { paths, scope } = fixture();
      const target = paths[level === 'global' ? 'project' : 'global'].directory;
      const file = join(target, 'settings.yaml');
      writeFileSync(file, 'improvements: {mode: proposals}\n');
      const before = readFileSync(file, 'utf8');
      const alias = join(scope.repository, 'alias');
      symlinkSync(target, alias, 'dir');
      paths[level] = { directory: alias, legacy: [] };
      const view = loadImprovementSettings(paths, scope, () => true);
      expect(view.project).toEqual({});
      expect(view.effective.mode).toBe('off');
      expect(view.reason?.code).toBe('project_consent_required');
      expect(
        planImprovements(paths, {
          scope,
          expectedRevision: view.revision,
          patch: { mode: 'automatic_probes' },
        }),
      ).toMatchObject({ ok: false, reason: 'invalid' });
      expect(readFileSync(file, 'utf8')).toBe(before);
    },
  );

  it('allows a project write to a distinct directory when neither source exists yet', () => {
    const { paths, scope } = fixture();
    paths.global.directory = join(scope.repository, 'new-global');
    paths.project.directory = join(scope.repository, 'new-project');
    const view = loadImprovementSettings(paths, scope);
    const plan = planImprovements(paths, {
      scope,
      expectedRevision: view.revision,
      patch: { mode: 'proposals' },
    });
    if (!plan.ok) throw new Error('expected valid project patch');
    commitEdit(plan);
    expect(loadImprovementSettings(paths, scope).project.mode).toBe('proposals');
  });

  it('refuses project writes when that source is the global directory', () => {
    const { paths, scope } = fixture();
    paths.project = paths.global;
    const file = join(paths.global.directory, 'settings.yaml');
    const before = readFileSync(file, 'utf8');
    const revision = loadImprovementSettings(paths, scope).revision;
    expect(
      planImprovements(paths, { scope, expectedRevision: revision, patch: { mode: 'proposals' } }),
    ).toMatchObject({ ok: false, reason: 'invalid' });
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('preserves private file permissions through atomic replacement', () => {
    const { paths, scope, revision, file } = fixture();
    chmodSync(file, 0o600);
    const plan = planImprovements(paths, {
      scope,
      expectedRevision: revision,
      patch: { mode: 'proposals' },
    });
    if (!plan.ok) throw new Error('expected valid patch');
    commitEdit(plan);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it.each(['global', 'project'] as const)(
    'refuses a %s external update after planning, including unrelated settings',
    (level) => {
      const { paths, scope, revision, file } = fixture();
      const before = readFileSync(file, 'utf8');
      const plan = planImprovements(paths, {
        scope,
        expectedRevision: revision,
        patch: { mode: 'proposals' },
      });
      if (!plan.ok) throw new Error('expected valid patch');
      const changed = join(paths[level].directory, 'settings.yaml');
      const external = `${readFileSync(changed, 'utf8')}external: retained\n`;
      writeFileSync(changed, external);
      expect(() => commitEdit(plan)).toThrow(/changed after it was read/);
      expect(readFileSync(changed, 'utf8')).toBe(external);
      if (level === 'global') expect(readFileSync(file, 'utf8')).toBe(before);
    },
  );

  it.each([
    'defaults: &defaults\n  analysis: {tokens: 100, cost: 5}\nimprovements:\n  <<: *defaults\n  mode: off\n',
    'defaults: &defaults {tokens: 100, cost: 5}\nimprovements:\n  analysis: *defaults\n  mode: off\n',
    'defaults: &defaults {analysis: {tokens: 100, cost: 5}, mode: off}\n<<: {improvements: *defaults}\n',
  ])('retains effective nested keys inherited through YAML merges and aliases', (yaml) => {
    const { paths, scope, file } = fixture();
    writeFileSync(file, yaml);
    const revision = loadImprovementSettings(paths, scope).revision;
    const plan = planImprovements(paths, {
      scope,
      expectedRevision: revision,
      patch: { analysis: { cost: 2 } },
    });
    if (!plan.ok) throw new Error('expected valid patch');
    commitEdit(plan);
    expect(loadImprovementSettings(paths, scope).raw.analysis).toEqual({ tokens: 100, cost: 2 });
  });

  it('patches one level and retains comments, neighbouring settings and nested fields', () => {
    const { paths, scope, revision, file } = fixture();
    const shared = readFileSync(join(paths.global.directory, 'settings.yaml'), 'utf8');
    const plan = planImprovements(paths, {
      scope,
      expectedRevision: revision,
      patch: { mode: 'proposals', analysis: { cost: 2 } },
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    commitEdit(plan);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('# retained');
    expect(text).toContain('max: 3');
    expect(text).toContain('tokens: 100');
    expect(text).toContain('cost: 2');
    expect(readFileSync(join(paths.global.directory, 'settings.yaml'), 'utf8')).toBe(shared);
    expect(loadImprovementSettings(paths, scope).revision).not.toBe(revision);
  });

  it.each([
    { typo: 1 },
    { min_roots: 2.5 },
    { analysis_period: Infinity },
    { mode: 'unknown' },
    { changes: ['script'] },
  ])('rejects the whole patch without writing %j', (patch) => {
    const { paths, scope, revision, file } = fixture();
    const before = readFileSync(file, 'utf8');
    const result = planImprovements(paths, {
      scope,
      expectedRevision: revision,
      patch: patch as ImprovementSettings,
    });
    expect(result.ok).toBe(false);
    if (result.ok || result.reason !== 'invalid') throw new Error('expected validation refusal');
    expect(result.errors[0]?.path).toMatch(/^swarm\.improvements\./);
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('refuses stale versions when either source or the scope changed without writing', () => {
    const { paths, scope, revision, file } = fixture();
    const before = readFileSync(file, 'utf8');
    writeFileSync(
      join(paths.global.directory, 'settings.yaml'),
      'improvements: {mode: proposals}\n',
    );
    const result = planImprovements(paths, {
      scope,
      expectedRevision: revision,
      patch: { mode: 'proposals' },
    });
    expect(result).toMatchObject({ ok: false, reason: 'conflict' });
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('writes the shared level without borrowing project consent or touching project YAML', () => {
    const { paths, file } = fixture();
    const before = readFileSync(file, 'utf8');
    const scope = { level: 'global' as const };
    const revision = loadImprovementSettings(paths, scope).revision;
    const plan = planImprovements(paths, {
      scope,
      expectedRevision: revision,
      patch: { mode: 'proposals' },
    });
    if (!plan.ok) throw new Error('expected valid global patch');
    commitEdit(plan);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(loadImprovementSettings(paths, scope).raw.mode).toBe('proposals');
  });

  it('refuses a revision obtained for a different pipeline', () => {
    const { paths, scope, revision } = fixture();
    expect(
      planImprovements(paths, {
        scope: { ...scope, pipeline: 'other' },
        expectedRevision: revision,
        patch: { mode: 'proposals' },
      }),
    ).toMatchObject({ ok: false, reason: 'conflict' });
  });

  it('cannot edit a corrupted policy as if it were a permissive default', () => {
    const { paths, scope, revision, file } = fixture();
    writeFileSync(file, 'improvements: {mode: invented}\n');
    const before = readFileSync(file, 'utf8');
    expect(
      planImprovements(paths, { scope, expectedRevision: revision, patch: { mode: 'proposals' } }),
    ).toMatchObject({ ok: false, reason: 'invalid' });
    expect(readFileSync(file, 'utf8')).toBe(before);
  });
});
