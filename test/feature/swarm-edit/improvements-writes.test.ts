import { mkdtempSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { commitEdit, revisionOf } from '../../../src/feature/swarm-edit/repositories/documents.ts';
import type { EditPlan } from '../../../src/feature/swarm-edit/types/editor.ts';
import { planSettings } from '../../../src/feature/swarm-edit/services/plan-settings.ts';
import { planImprovements } from '../../../src/feature/swarm-edit/services/improvements/plan.ts';
import { loadImprovementSettings } from '../../../src/feature/swarm-config/services/index.ts';
import { planMcpServer } from '../../../src/feature/swarm-edit/services/mcp/plan-mcp-server.ts';

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, writeFileSync: vi.fn(fs.writeFileSync) };
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'aip-policy-writers-'));
  const file = join(root, 'settings.yaml');
  const original = 'improvements: {mode: off}\n';
  writeFileSync(file, original);
  const text = 'improvements: {mode: proposals}\n';
  const plan: Extract<EditPlan, { ok: true }> = {
    ok: true,
    file,
    text,
    revision: revisionOf(text),
    sources: [{ file, revision: revisionOf(original) }],
  };
  return { root, file, original, plan };
}

describe('exclusive improvement writes', () => {
  it.each([
    'changes: &allowed [additional_prompt]\n  pipelines: *allowed',
    'changes: [&kind additional_prompt]\n  pipelines: [*kind]',
    'changes: &allowed [&kind additional_prompt]\n  pipelines: *allowed',
  ])('clears an aliased permission list without changing other values: %s', (settings) => {
    const { root, file } = fixture();
    const paths = {
      global: { directory: root, legacy: [] },
      project: { directory: join(root, 'project'), legacy: [] },
    };
    writeFileSync(
      file,
      `max: &parallel 3\nprobe_concurrency: *parallel\nimprovements:\n  ${settings}\n`,
    );
    const plan = planImprovements(paths, {
      scope: { level: 'global' },
      expectedRevision: loadImprovementSettings(paths, { level: 'global' }).revision,
      patch: { changes: [] },
    });
    if (!plan.ok) throw new Error('expected valid patch');
    commitEdit(plan);
    const saved = loadImprovementSettings(paths, { level: 'global' });
    expect(saved.raw.changes).toEqual([]);
    expect(saved.raw.pipelines).toEqual(['additional_prompt']);
    expect(readFileSync(file, 'utf8')).toContain('probe_concurrency: *parallel');
  });

  it('saves an anchored scalar budget edit without increasing the aliased sibling budget', () => {
    const { root, file } = fixture();
    const paths = {
      global: { directory: root, legacy: [] },
      project: { directory: join(root, 'project'), legacy: [] },
    };
    writeFileSync(file, 'improvements:\n  analysis: {cost: &cap 5}\n  generation: {cost: *cap}\n');
    const plan = planImprovements(paths, {
      scope: { level: 'global' },
      expectedRevision: loadImprovementSettings(paths, { level: 'global' }).revision,
      patch: { analysis: { cost: 10 } },
    });
    if (!plan.ok) throw new Error('expected valid patch');
    commitEdit(plan);
    const saved = loadImprovementSettings(paths, { level: 'global' });
    expect(saved.raw.analysis?.cost).toBe(10);
    expect(saved.raw.generation?.cost).toBe(5);
    expect(saved.effective.limits.analysis.cost).toBe(10);
    expect(saved.effective.limits.generation.cost).toBe(5);
  });

  it.each(['ordinary', 'improvements', 'mcp'] as const)(
    'rejects a stale %s plan after the other supported writer commits',
    (stale) => {
      const { root, file } = fixture();
      const original = 'max: 3\nimprovements: {mode: automatic_probes}\n';
      writeFileSync(file, original);
      const paths = {
        global: { directory: root, legacy: [] },
        project: { directory: join(root, 'project'), legacy: [] },
      };
      const ordinary =
        stale === 'mcp'
          ? planMcpServer(paths, {
              level: 'global',
              name: 'test',
              value: { command: 'test', args: [], env: {}, allSpecialists: false },
              revision: revisionOf(original),
            })
          : planSettings(paths, {
              level: 'global',
              values: { max: 4 },
              revision: revisionOf(original),
            });
      const improvements = planImprovements(paths, {
        scope: { level: 'global' },
        expectedRevision: loadImprovementSettings(paths, { level: 'global' }).revision,
        patch: { mode: 'off' },
      });
      if (!ordinary.ok || !improvements.ok) throw new Error('expected valid plans');
      const winner = stale === 'improvements' ? ordinary : improvements;
      commitEdit(winner);
      expect(() => commitEdit(stale === 'improvements' ? improvements : ordinary)).toThrow(
        /changed after it was read/,
      );
      expect(readFileSync(file, 'utf8')).toBe(winner.text);
      if (stale === 'mcp') {
        expect(loadImprovementSettings(paths, { level: 'global' }).effective.mode).toBe('off');
      }
    },
  );

  it('cleans its temporary after a failed write and permits retry without restart', () => {
    const { root, file, original, plan } = fixture();
    const write = vi.mocked(writeFileSync);
    const actual = write.getMockImplementation()!;
    write.mockImplementation((...args: Parameters<typeof writeFileSync>) => {
      if (typeof args[0] === 'number') throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
      return actual(...args);
    });
    try {
      expect(() => commitEdit(plan)).toThrow('ENOSPC');
    } finally {
      write.mockImplementation(actual);
    }
    expect(readFileSync(file, 'utf8')).toBe(original);
    expect(readdirSync(root)).toEqual(['settings.yaml']);
    commitEdit(plan);
    expect(readFileSync(file, 'utf8')).toBe(plan.text);
    expect(readdirSync(root)).toEqual(['settings.yaml']);
  });

  it('refuses an active writer without deleting its lock and permits retry after release', () => {
    const { root, file, original, plan } = fixture();
    const lock = join(root, '.settings.yaml.aip-edit.lock');
    writeFileSync(lock, 'other writer', { flag: 'wx' });
    expect(() => commitEdit(plan)).toThrow(/being edited/);
    expect(readFileSync(file, 'utf8')).toBe(original);
    expect(readFileSync(lock, 'utf8')).toBe('other writer');
    unlinkSync(lock);
    commitEdit(plan);
    expect(readFileSync(file, 'utf8')).toBe(plan.text);
    expect(readdirSync(root)).toEqual(['settings.yaml']);
  });

  it('locks revision sources too and releases only its own earlier locks on conflict', () => {
    const { root, file, original, plan } = fixture();
    const source = join(root, 'z-shared.yaml');
    writeFileSync(source, original);
    plan.sources!.push({ file: source, revision: revisionOf(original) });
    const lock = join(root, '.z-shared.yaml.aip-edit.lock');
    writeFileSync(lock, 'other writer', { flag: 'wx' });
    expect(() => commitEdit(plan)).toThrow(/being edited/);
    expect(readFileSync(file, 'utf8')).toBe(original);
    expect(readdirSync(root).sort()).toEqual([
      '.z-shared.yaml.aip-edit.lock',
      'settings.yaml',
      'z-shared.yaml',
    ]);
  });

  it('rejects a second plan with the same revision after the first writer commits', () => {
    const { root, file, plan } = fixture();
    commitEdit(plan);
    expect(() => commitEdit({ ...plan, text: 'improvements: {mode: off}\n' })).toThrow(
      /changed after it was read/,
    );
    expect(readFileSync(file, 'utf8')).toBe(plan.text);
    expect(readdirSync(root)).toEqual(['settings.yaml']);
  });

  it('does not remove a pre-existing temporary file when exclusive creation fails', () => {
    const { root, file, original, plan } = fixture();
    const temporary = join(root, `.settings.yaml.tmp-${process.pid}`);
    writeFileSync(temporary, 'belongs to another writer', { flag: 'wx' });
    expect(() => commitEdit(plan)).toThrow(/EEXIST/);
    expect(readFileSync(temporary, 'utf8')).toBe('belongs to another writer');
    expect(readFileSync(file, 'utf8')).toBe(original);
    expect(readdirSync(root).sort()).toEqual([
      `.settings.yaml.tmp-${process.pid}`,
      'settings.yaml',
    ]);
  });
});
