import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { planImprovements } from '../../../src/feature/swarm-edit/services/improvements/plan.ts';
import { commitEdit } from '../../../src/feature/swarm-edit/repositories/documents.ts';
import {
  loadImprovementSettings,
  parseYaml,
} from '../../../src/feature/swarm-config/services/index.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'aip-policy-reset-'));
  roots.push(root);
  mkdirSync(join(root, 'project'));
  const paths = {
    global: { directory: root, legacy: [] },
    project: { directory: join(root, 'project'), legacy: [] },
  };
  writeFileSync(
    join(root, 'settings.yaml'),
    'improvements: {mode: automatic_probes, analysis: {cost: 10}}\n',
  );
  const file = join(root, 'project', 'settings.yaml');
  writeFileSync(file, 'max: 3\nimprovements: {mode: proposals, analysis: {cost: 3, tokens: 30}}\n');
  const scope = { level: 'project' as const, repository: root };
  const expectedRevision = loadImprovementSettings(paths, scope).revision;
  return { root, file, paths, scope, expectedRevision };
}
describe('revision-checked improvement inheritance', () => {
  it('removes just selected project leaves without granting inherited consent', () => {
    const f = fixture();
    const plan = planImprovements(f.paths, {
      scope: f.scope,
      expectedRevision: f.expectedRevision,
      patch: {},
      reset: ['mode', 'analysis.cost'],
    });
    if (!plan.ok) throw new Error('expected reset plan');
    commitEdit(plan);
    const next = loadImprovementSettings(f.paths, f.scope);
    expect(next.raw).toEqual({ analysis: { tokens: 30 } });
    expect(next.effective.mode).toBe('off');
    expect(next.reason?.code).toBe('project_consent_required');
    expect(readFileSync(f.file, 'utf8')).toContain('max: 3');
    expect(readFileSync(join(f.root, 'settings.yaml'), 'utf8')).toContain('cost: 10');
  });
  it.each(['__proto__.mode', 'analysis', 'max', 'analysis.missing'])(
    'rejects non-policy reset %s',
    (reset) => {
      const f = fixture();
      expect(
        planImprovements(f.paths, {
          scope: f.scope,
          expectedRevision: f.expectedRevision,
          patch: {},
          reset: [reset],
        }),
      ).toMatchObject({ ok: false, reason: 'invalid' });
    },
  );
  it('rejects an overlapping patch and a stale reset without writing', () => {
    const f = fixture();
    expect(
      planImprovements(f.paths, {
        scope: f.scope,
        expectedRevision: f.expectedRevision,
        patch: { mode: 'off' },
        reset: ['mode'],
      }),
    ).toMatchObject({ ok: false, reason: 'invalid' });
    expect(
      planImprovements(f.paths, {
        scope: f.scope,
        expectedRevision: 'old',
        patch: {},
        reset: ['mode'],
      }),
    ).toMatchObject({ ok: false, reason: 'conflict' });
    expect(loadImprovementSettings(f.paths, f.scope).raw.mode).toBe('proposals');
  });
  it('preserves external aliases when removing an anchored policy field', () => {
    const f = fixture();
    writeFileSync(f.file, 'improvements: {mode: proposals, analysis: {cost: &cap 3}}\nmax: *cap\n');
    const plan = planImprovements(f.paths, {
      scope: f.scope,
      expectedRevision: loadImprovementSettings(f.paths, f.scope).revision,
      patch: {},
      reset: ['analysis.cost'],
    });
    if (!plan.ok) throw new Error('expected reset plan');
    commitEdit(plan);
    expect(parseYaml(readFileSync(f.file, 'utf8'), f.file)).toMatchObject({
      max: 3,
      improvements: { analysis: {} },
    });
  });
});
