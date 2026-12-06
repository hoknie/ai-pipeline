import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  decisionEditor,
  installDecisionOverlays,
} from '../../src/app/improvements/decisions/editor.ts';
import { decisionEditorError } from '../../src/app/improvements/decisions/editor-errors.ts';
import { ConfigLoadError } from '../../src/feature/swarm-config/types/index.ts';
import { RUNTIMES } from '../../src/feature/swarm-config/types/index.ts';
import {
  ConfigService,
  candidateDigest,
  candidateSnapshot,
  loadImprovementBaseline,
} from '../../src/feature/swarm-config/services/index.ts';
import type { AgentsService } from '../../src/feature/agents/services/index.ts';
import type {
  ActiveImprovementOverlay,
  DecisionBinding,
} from '../../src/feature/improvements/types/index.ts';
import * as files from '../../src/feature/swarm-config/repositories/config-files.ts';
import { projectImprovementApproval } from '../../src/feature/swarm-edit/services/index.ts';
import {
  readGenerationSkills,
  readGenerationSource,
} from '../../src/app/improvements/generation-source.ts';
import { decisionsFixture } from '../feature/improvements/decisions-fixture.ts';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'aip-overlays-'));
  roots.push(root);
  const repository = join(root, 'repo');
  mkdirSync(join(repository, 'aip'), { recursive: true });
  const path = join(repository, 'aip', 'settings.yaml');
  writeFileSync(path, 'max: 3\n');
  mkdirSync(join(repository, 'aip', 'specialists'));
  mkdirSync(join(repository, 'aip', 'pipelines'));
  writeFileSync(
    join(repository, 'aip', 'specialists', 'reviewer.yaml'),
    'name: Reviewer\nmodel: sonnet\n',
  );
  writeFileSync(
    join(repository, 'aip', 'pipelines', 'task.yaml'),
    'steps:\n  - { id: review, specialist: reviewer }\n',
  );
  const config = new ConfigService({
    environment: { HOME: root, XDG_CONFIG_HOME: join(root, 'config') },
  });
  const catalog = vi.fn(() =>
    Object.fromEntries(RUNTIMES.map((runtime) => [runtime, { skills: [] }])),
  );
  const deps = {
    config,
    agents: {
      catalog,
      models: async () => ({ claude: { models: [{ id: 'sonnet' }], error: null } }),
      isEnabled: () => true,
      commandFor: () => process.execPath,
      environment: {},
    } as unknown as AgentsService,
  };
  const overlays: ActiveImprovementOverlay[] = [];
  installDecisionOverlays(deps, () => overlays);
  function approve(id: string, max: number) {
    const source = config.improvementBaseline(repository);
    const after = structuredClone(source);
    (after.tree as { swarm: { max: number } }).swarm.max = max;
    after.config.max = max;
    const beforeSnapshot = candidateSnapshot({ tree: source.tree, config: source.config });
    const afterSnapshot = candidateSnapshot({ tree: after.tree, config: after.config });
    const overlay: ActiveImprovementOverlay = {
      repository,
      pipeline: 'feature',
      step: 'review',
      sourceKind: 'managed',
      file: 'managed:test',
      before: candidateDigest(beforeSnapshot),
      after: candidateDigest(afterSnapshot),
      beforeSnapshot,
      afterSnapshot,
      sourceVersions: {
        ...source.sourceVersions,
        'skills:manifest': candidateDigest(candidateSnapshot([])),
      },
      operation: { kind: 'additional_prompt', text: 'Verify' },
      diff: '',
      decisionId: id,
      revision: 1,
    };
    overlays.push(overlay);
    return overlay;
  }
  return { ...deps, root, path, repository, catalog, overlays, approve };
}

async function bindingFor(f: ReturnType<typeof setup>): Promise<DecisionBinding> {
  const fixture = decisionsFixture();
  try {
    await fixture.input();
    const binding = fixture.preview.mock.calls[0]![0];
    const source = readGenerationSource(f, f.repository);
    const operation = { kind: 'additional_prompt' as const, text: 'Verify boundaries' };
    const projected = projectImprovementApproval({
      ...source,
      pipeline: 'task',
      step: 'review',
      operation,
      modelAvailable: () => true,
    });
    return {
      ...binding,
      repository: f.repository,
      pipeline: 'task',
      candidate: {
        ...binding.candidate,
        baseSnapshot: projected.baseSnapshot,
        resultSnapshot: projected.resultSnapshot,
        provenance: {
          ...binding.candidate.provenance!,
          operation,
          target: { ...binding.candidate.provenance!.target, pipeline: 'task', step: 'review' },
          baselineVersions: { harness: candidateDigest(candidateSnapshot(source.sourceVersions)) },
        },
      },
    };
  } finally {
    fixture.database.close();
  }
}

it.each(['ambiguous', 'unreadable'])(
  'falls back to physical config for an %s skill catalog but refuses strict verification',
  async (kind) => {
    const f = setup();
    const overlay = f.approve('first', 4);
    expect(f.config.load(f.repository).max).toBe(4);
    const editor = decisionEditor(f);
    const binding = await bindingFor(f);
    await expect(editor.preview(binding)).resolves.toMatchObject({
      repository: f.repository,
      pipeline: 'task',
    });
    if (kind === 'ambiguous') {
      f.catalog.mockReturnValue({
        ...f.catalog(),
        claude: {
          skills: [
            { name: 'review', file: join(f.root, 'one') },
            { name: 'review', file: join(f.root, 'two') },
          ],
        },
        opencode: { skills: [] },
      } as unknown as ReturnType<typeof f.catalog>);
      writeFileSync(join(f.root, 'one'), 'First skill');
    } else
      f.catalog.mockReturnValue({
        ...f.catalog(),
        claude: { skills: [{ name: 'review', file: join(f.root, 'missing-skill') }] },
      } as unknown as ReturnType<typeof f.catalog>);
    expect(f.config.load(f.repository).max).toBe(3);
    expect(f.config.loadSources(f.repository).config.max).toBe(3);
    expect(() => editor.verify(overlay)).toThrow('Configuration sources could not be verified');
    await expect(editor.preview(binding)).rejects.toMatchObject({
      code: 'improvements.source_unavailable',
    });
    expect(f.overlays).toEqual([overlay]);
  },
);

it('selects overlays and records strict provenance from one captured skill snapshot', () => {
  const f = setup();
  const skill = join(f.root, 'skill.md');
  writeFileSync(skill, 'Version A');
  f.catalog.mockReturnValue({
    ...f.catalog(),
    claude: { skills: [{ name: 'review', file: skill }] },
    opencode: { skills: [] },
  } as unknown as ReturnType<typeof f.catalog>);
  const captured = readGenerationSkills(f, f.repository);
  const overlay = f.approve('first', 4);
  overlay.sourceVersions['skills:manifest'] = candidateDigest(candidateSnapshot(captured));
  const apply = f.config.approvedConfiguration!;
  f.config.approvedConfiguration = (repository, source, skills) => {
    // The disk changes after strict capture but before managed-layer selection.
    writeFileSync(skill, 'Version B');
    return apply(repository, source, skills);
  };
  f.catalog.mockClear();
  const source = readGenerationSource(f, f.repository);
  expect(f.catalog).toHaveBeenCalledOnce();
  expect(source.config.max).toBe(4);
  expect(source.skills).toEqual(captured);
  expect(source.sourceVersions['skills:manifest']).toBe(overlay.sourceVersions['skills:manifest']);
  expect(source.sourceVersions).toHaveProperty('managed:first', overlay.after);
  const next = readGenerationSource(f, f.repository);
  expect(next.config.max).toBe(3);
  expect(next.skills[0]!.content).toBe('Version B');
  expect(next.sourceVersions).not.toHaveProperty('managed:first');
});

it('materializes a new physical-base layer after drift while retaining the original audit layer', () => {
  const f = setup();
  const first = f.approve('first', 4);
  writeFileSync(f.path, 'max: 5\n');
  expect(f.config.load(f.repository).max).toBe(5);
  expect(
    f.config.improvementBaseline(f.repository).sourceVersions['managed:first'],
  ).toBeUndefined();
  expect(() => decisionEditor(f).verify(first)).toThrow('your edits were preserved');
  const second = f.approve('second', 6);
  expect(f.config.load(f.repository).max).toBe(6);
  expect(f.config.improvementBaseline(f.repository).sourceVersions).toMatchObject({
    'managed:second': second.after,
  });
  expect(
    f.config.improvementBaseline(f.repository).sourceVersions['managed:first'],
  ).toBeUndefined();
  expect(f.overlays).toEqual([first, second]);
});

it('loads metadata, config and overlay versions from one validated read', () => {
  const f = setup();
  const original = loadImprovementBaseline(f.config.pathsOf(f.repository));
  const read = vi.spyOn(files, 'readLevel');
  const approve = vi
    .fn((_repository, source) => source)
    .mockImplementationOnce((_repository, source) => {
      expect(source).toEqual(original);
      writeFileSync(f.path, 'max: 8\n');
      return source;
    });
  f.config.approvedConfiguration = approve;
  expect(f.config.loadSources(f.repository)).toMatchObject({
    config: { max: 3 },
    files: expect.arrayContaining([f.path]),
  });
  expect(read).toHaveBeenCalledTimes(2);
  expect(approve).toHaveBeenCalledTimes(1);
  expect(f.config.load(f.repository).max).toBe(8);
});

it('redacts validation messages, file names, syntax and unexpected source failures', () => {
  expect(() =>
    decisionEditorError(
      new ConfigLoadError({
        kind: 'invalid',
        errors: [
          { path: 'swarm.max', message: 'secret YAML', file: 'private.yaml' },
          { path: 'secret\nYAML', message: 'secret YAML' },
        ],
      }),
    ),
  ).toThrow('Configuration is invalid (swarm.max)');
  expect(() =>
    decisionEditorError(
      new ConfigLoadError({ kind: 'syntax', path: 'secret', message: 'private YAML' }),
    ),
  ).toThrow('Configuration is invalid');
  expect(() => decisionEditorError(new Error('secret'))).toThrow(
    'Configuration sources could not be verified',
  );
});

it('normalizes configuration failures in both preview and strict verify', async () => {
  const f = setup();
  const overlay = f.approve('first', 4);
  writeFileSync(f.path, 'max: secret-invalid-value\n');
  const editor = decisionEditor(f);
  await expect(
    editor.preview({ repository: f.repository } as DecisionBinding),
  ).rejects.toMatchObject({
    code: 'improvements.config_invalid',
    message: 'Configuration is invalid (swarm.max)',
  });
  expect(() => editor.verify(overlay)).toThrow('Configuration is invalid (swarm.max)');
});
