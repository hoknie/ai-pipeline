import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  decisionEditor,
  installDecisionOverlays,
} from '../../../src/app/improvements/decisions/editor.ts';
import { projectImprovementApproval } from '../../../src/feature/swarm-edit/services/index.ts';
import {
  candidateDigest,
  candidateSnapshot,
  loadImprovementBaseline,
  ConfigService,
} from '../../../src/feature/swarm-config/services/index.ts';
import { RUNTIMES } from '../../../src/feature/swarm-config/types/index.ts';
import type { ActiveImprovementOverlay } from '../../../src/feature/improvements/types/index.ts';
import type { AgentsService } from '../../../src/feature/agents/services/index.ts';

const cleanup: string[] = [];
afterEach(() =>
  cleanup.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })),
);

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'aip-approval-sources-'));
  cleanup.push(directory);
  const global = join(directory, 'global'),
    project = join(directory, 'project');
  mkdirSync(join(global, 'specialists'), { recursive: true });
  mkdirSync(join(project, 'pipelines'), { recursive: true });
  const inherited = join(global, 'specialists', 'shared.yaml');
  writeFileSync(inherited, '# user comment\nname: Shared\nmodel: sonnet\n');
  const pipeline = join(project, 'pipelines', 'task.yaml');
  writeFileSync(pipeline, '# project bytes\nsteps:\n  - { id: review, specialist: shared }\n');
  const paths = {
    global: { directory: global, legacy: [] },
    project: { directory: project, legacy: [] },
  };
  const config = new ConfigService({
    environment: { HOME: directory, XDG_CONFIG_HOME: directory },
  });
  config.pathsOf = () => paths;
  config.home = () => directory;
  const agents = {
    catalog: () => Object.fromEntries(RUNTIMES.map((runtime) => [runtime, { skills: [] }])),
  } as unknown as AgentsService;
  const source = loadImprovementBaseline(paths);
  const operation = { kind: 'additional_prompt' as const, text: 'Inspect boundary conditions' };
  const result = projectImprovementApproval({
    ...source,
    pipeline: 'task',
    step: 'review',
    operation,
    skills: [],
    modelAvailable: () => true,
  });
  const beforeSnapshot = candidateSnapshot({ tree: source.tree, config: source.config });
  const afterSnapshot = candidateSnapshot({ tree: result.tree, config: result.config });
  const overlay: ActiveImprovementOverlay = {
    repository: directory,
    pipeline: 'task',
    step: 'review',
    sourceKind: 'managed',
    file: 'managed:task/review',
    beforeSnapshot,
    afterSnapshot,
    before: candidateDigest(beforeSnapshot),
    after: candidateDigest(afterSnapshot),
    diff: 'approved prompt',
    operation,
    sourceVersions: { ...source.sourceVersions, 'skills:manifest': candidateDigest('[]') },
    decisionId: 'decision-one',
    revision: 1,
  };
  return { directory, inherited, pipeline, config, source, overlay, deps: { config, agents } };
}

describe('approved source freshness and validation', () => {
  it('uses the managed version without changing YAML bytes', () => {
    const f = fixture();
    const before = readFileSync(f.pipeline, 'utf8');
    installDecisionOverlays(f.deps, () => [f.overlay]);
    const active = f.config.approvedConfiguration!(f.directory, f.source);
    expect(active.config.pipelines[0]!.steps[0]!.additionalPrompt).toBe(
      'Inspect boundary conditions',
    );
    expect(readFileSync(f.pipeline, 'utf8')).toBe(before);
    expect(readFileSync(f.inherited, 'utf8')).toContain('# user comment');
  });
  it.each(['inherited', 'project'])(
    'refuses %s drift on rollback but reads current physical sources for future tasks',
    (target) => {
      const f = fixture();
      const file = target === 'inherited' ? f.inherited : f.pipeline;
      const edited = `${readFileSync(file, 'utf8')}# user edited this dependency\n`;
      writeFileSync(file, edited);
      expect(() => decisionEditor(f.deps).verify(f.overlay)).toThrow('sources changed');
      installDecisionOverlays(f.deps, () => [f.overlay]);
      const current = loadImprovementBaseline(f.config.pathsOf(f.directory));
      expect(f.config.approvedConfiguration!(f.directory, current)).toBe(current);
      expect(f.config.load(f.directory)).toEqual(current.config);
      expect(f.config.loadSources(f.directory).config).toEqual(current.config);
      expect(f.config.improvementBaseline(f.directory).sourceVersions).not.toHaveProperty(
        'managed:decision-one',
      );
      expect(() => decisionEditor(f.deps).verify(f.overlay)).toThrow('sources changed');
      expect(readFileSync(file, 'utf8')).toBe(edited);
    },
  );
  it.each(['no_files', 'legacy'])('preserves %s errors with the overlay hook installed', (kind) => {
    const f = fixture();
    installDecisionOverlays(f.deps, () => []);
    rmSync(f.config.pathsOf(f.directory).global.directory, { recursive: true });
    rmSync(f.config.pathsOf(f.directory).project.directory, { recursive: true });
    if (kind === 'legacy') {
      const legacy = join(f.directory, 'swarm.yaml');
      writeFileSync(legacy, 'swarm: {}');
      f.config.pathsOf(f.directory).project.legacy.push(legacy);
    }
    for (const read of [
      () => f.config.load(f.directory),
      () => f.config.loadSources(f.directory),
    ]) {
      try {
        read();
        throw new Error('expected load failure');
      } catch (error) {
        expect(error).toMatchObject({ detail: { kind } });
      }
    }
  });
  it('keeps an unrelated newly configured pipeline usable without applying stale approval', () => {
    const f = fixture();
    installDecisionOverlays(f.deps, () => [f.overlay]);
    writeFileSync(
      join(f.directory, 'project', 'pipelines', 'other.yaml'),
      'steps:\n  - { id: inspect, specialist: shared }\n',
    );
    const current = f.config.load(f.directory);
    expect(current.pipelines.map((pipeline) => pipeline.id)).toContain('other');
    expect(
      current.pipelines.find((pipeline) => pipeline.id === 'task')!.steps[0]!.additionalPrompt,
    ).toBeNull();
    expect(() => decisionEditor(f.deps).verify(f.overlay)).toThrow('sources changed');
  });
  it('validates the whole projected configuration before publication', () => {
    const f = fixture();
    const invalid = JSON.parse(f.overlay.afterSnapshot);
    invalid.tree.swarm.pipelines.task.steps[0].specialist = 'missing';
    expect(() =>
      decisionEditor(f.deps).verify({ ...f.overlay, afterSnapshot: candidateSnapshot(invalid) }),
    ).toThrow('specialist');
  });
  it('reads the tip of sequential accepted versions and restores its parent after rollback', () => {
    const f = fixture();
    const prior = JSON.parse(f.overlay.afterSnapshot);
    const projected = projectImprovementApproval({
      ...prior,
      pipeline: 'task',
      step: 'review',
      operation: { kind: 'additional_prompt', text: 'Inspect asynchronous races' },
      skills: [],
      modelAvailable: () => true,
    });
    const afterSnapshot = candidateSnapshot({ tree: projected.tree, config: projected.config });
    const second = {
      ...f.overlay,
      decisionId: 'decision-two',
      beforeSnapshot: f.overlay.afterSnapshot,
      before: f.overlay.after,
      afterSnapshot,
      after: candidateDigest(afterSnapshot),
      sourceVersions: { ...f.overlay.sourceVersions, 'managed:decision-one': f.overlay.after },
    };
    let active = [second, f.overlay];
    installDecisionOverlays(f.deps, () => active);
    const read = () =>
      f.config.approvedConfiguration!(f.directory, f.source).config.pipelines[0]!.steps[0]!
        .additionalPrompt;
    expect(read()).toBe('Inspect boundary conditions\n\nInspect asynchronous races');
    active = [f.overlay];
    expect(read()).toBe('Inspect boundary conditions');
    active = [];
    expect(read()).toBeNull();
  });
});
