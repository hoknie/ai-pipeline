import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  readGenerationSource,
  prepareGenerationModels,
} from '../../../src/app/improvements/generation-source.ts';
import {
  ConfigService,
  materializeImprovementCandidate,
} from '../../../src/feature/swarm-config/services/index.ts';
import type { AgentsService } from '../../../src/feature/agents/services/index.ts';
import type { RunsServices } from '../../../src/feature/runs/services/index.ts';
import type { Hypothesis } from '../../../src/feature/improvements/types/index.ts';
import { generationPreparation } from '../../../src/app/improvements/preparation.ts';
import {
  RUNTIMES,
  type Runtime,
  type Specialist,
} from '../../../src/feature/swarm-config/types/index.ts';

const temporary: string[] = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'aip-generation-source-'));
  temporary.push(root);
  const repository = join(root, 'project');
  const global = join(root, 'config', 'aip');
  const local = join(repository, 'aip');
  for (const directory of [join(global, 'specialists'), join(local, 'pipelines')])
    mkdirSync(directory, { recursive: true });
  const specialistFile = join(global, 'specialists', 'worker.yaml');
  writeFileSync(specialistFile, 'name: Worker\nmodel: sonnet\nskills: [tests]\n');
  const pipelineFile = join(local, 'pipelines', 'task.yaml');
  writeFileSync(pipelineFile, 'steps:\n  - { id: review, specialist: worker }\n');
  const skillFile = join(root, 'SKILL.md');
  writeFileSync(skillFile, 'Inspect tests');
  const config = new ConfigService({
    environment: { HOME: root, XDG_CONFIG_HOME: join(root, 'config') },
  });
  const catalog = Object.fromEntries(
    RUNTIMES.map((runtime) => [
      runtime,
      {
        tools: [],
        skills: runtime === 'claude' ? [{ name: 'tests', source: 'project', file: skillFile }] : [],
      },
    ]),
  );
  const agents = {
    catalog: () => catalog,
    models: async () =>
      Object.fromEntries(
        RUNTIMES.map((runtime) => [runtime, { error: null, models: [{ id: 'sonnet' }] }]),
      ),
    isEnabled: () => true,
    commandFor: () => process.execPath,
    environment: {},
  } as unknown as AgentsService;
  return { config, agents, repository, specialistFile, pipelineFile, skillFile, global };
}

describe('versioned generation source', () => {
  it.each(['mode', 'change', 'availability'] as const)(
    'explains concrete %s policy denial before generation',
    (denial) => {
      const f = fixture();
      const policy = f.config.resolveImprovementPolicy(f.repository, 'task');
      f.config.resolveImprovementPolicy = () => ({
        ...policy,
        mode: denial === 'mode' ? 'proposals' : 'automatic_probes',
        changes: denial === 'change' ? [] : ['additional_prompt'],
        unavailableReason: denial === 'availability' ? { code: 'model_unavailable' } : null,
      });
      const runs = { states: { lookup: () => undefined } } as unknown as Pick<
        RunsServices,
        'states'
      >;
      const preparation = generationPreparation(f.config, f.agents, () => () => true, runs);
      expect(
        preparation.policy({
          repository: f.repository,
          pipeline: 'task',
          target: { pipeline: 'task', step: 'review', changeKind: 'additional_prompt' },
        } as Hypothesis),
      ).toMatchObject({
        allowed: false,
        reason:
          denial === 'availability'
            ? 'model_unavailable'
            : denial === 'mode'
              ? 'improvements.generation_mode_denied'
              : 'improvements.generation_change_denied',
      });
    },
  );

  it('pins the source run variant through app baseline and materialization', async () => {
    const f = fixture();
    writeFileSync(
      f.pipelineFile,
      'steps:\n  - { id: review, specialist: worker }\nvariants:\n  strict:\n    steps:\n      review: { additional_prompt: Inspect edge cases }\n',
    );
    let variant = 'strict';
    const runs = {
      states: {
        lookup: () => ({
          run: {
            repository: f.repository,
            pipeline: 'task',
            variant,
          },
        }),
      },
    } as unknown as Pick<RunsServices, 'states'>;
    const hypothesis = {
      repository: f.repository,
      pipeline: 'task',
      sourceRootIds: ['one', 'two'],
      evidenceRootIds: ['one', 'two'],
      target: { pipeline: 'task', step: 'review', changeKind: 'additional_prompt' },
    } as Hypothesis;
    const preparation = generationPreparation(f.config, f.agents, () => () => true, runs);
    const baseline = await preparation.baseline(hypothesis);
    expect(baseline.context).toMatchObject({ additionalPrompt: 'Inspect edge cases' });
    expect(JSON.parse(baseline.materializationData!).variant).toBe('strict');
    variant = 'default'; // The paid call cannot change the frozen selection.
    const result = JSON.parse(
      await preparation.materialize(hypothesis, baseline, {
        kind: 'additional_prompt',
        text: 'Verify boundary assertions',
      }),
    );
    expect(result.pipelines[0].steps[0].additionalPrompt).toBe(
      'Inspect edge cases\n\nVerify boundary assertions',
    );
    expect(f.config.load(f.repository).pipelines[0]!.steps[0]!.additionalPrompt).toBeNull();
  });

  it('selects the variant from cited evidence while retaining historical problem roots', () => {
    const f = fixture();
    const runs = {
      states: {
        lookup: (id: string) => ({
          run: {
            repository: f.repository,
            pipeline: 'task',
            variant: id === 'expired' ? 'strict' : 'default',
          },
        }),
      },
    } as unknown as Pick<RunsServices, 'states'>;
    const hypothesis = {
      repository: f.repository,
      pipeline: 'task',
      sourceRootIds: ['expired', 'b', 'c'],
      evidenceRootIds: ['b', 'c'],
      sourceIds: ['event:b', 'event:c'],
      target: { pipeline: 'task', step: 'review', changeKind: 'additional_prompt' },
    } as Hypothesis;
    const preparation = generationPreparation(f.config, f.agents, () => () => true, runs);
    expect(JSON.parse(preparation.baseline(hypothesis).materializationData!).variant).toBe(
      'default',
    );
    expect(hypothesis.sourceRootIds).toEqual(['expired', 'b', 'c']);
  });

  it.each(['mixed', 'missing', 'empty'] as const)(
    'refuses %s source variants before generation',
    (failure) => {
      const f = fixture();
      const runs = {
        states: {
          lookup: (id: string) =>
            failure === 'missing'
              ? undefined
              : {
                  run: {
                    repository: f.repository,
                    pipeline: 'task',
                    variant: id === 'one' ? 'default' : 'strict',
                  },
                },
        },
      } as unknown as Pick<RunsServices, 'states'>;
      const hypothesis = {
        repository: f.repository,
        pipeline: 'task',
        sourceRootIds: failure === 'empty' ? [] : ['one', 'two'],
        evidenceRootIds: failure === 'empty' ? [] : ['one', 'two'],
      } as Hypothesis;
      const preparation = generationPreparation(f.config, f.agents, () => () => true, runs);
      expect(() => preparation.baseline(hypothesis)).toThrow(
        /source (variants are ambiguous|run is unavailable)/,
      );
    },
  );

  it('preserves shared origins in both executable snapshots and in the isolated clone', () => {
    const f = fixture();
    const source = readGenerationSource(f, f.repository);
    const skill = source.skills[0]!;
    const candidate = materializeImprovementCandidate({
      ...source,
      pipeline: 'task',
      step: 'review',
      operation: { kind: 'skill_reference', skill: 'edges' },
      skills: [...source.skills, { ...skill, name: 'edges' }],
      modelAvailable: () => true,
    });
    const base = JSON.parse(candidate.baseSnapshot);
    const result = JSON.parse(candidate.resultSnapshot);
    expect(base.specialists[0].level).toBe('global');
    expect(
      result.specialists.every((specialist: Specialist) => specialist.level === 'global'),
    ).toBe(true);
    expect(source.config).toEqual(f.config.load(f.repository));
  });

  it('captures immutable input and detects file bytes, added sources and skill drift without writes', () => {
    const f = fixture();
    const original = [f.specialistFile, f.pipelineFile, f.skillFile].map((file) =>
      readFileSync(file, 'utf8'),
    );
    const baseline = readGenerationSource(f, f.repository);
    expect(readGenerationSource(f, f.repository)).toEqual(baseline);
    expect(
      [f.specialistFile, f.pipelineFile, f.skillFile].map((file) => readFileSync(file, 'utf8')),
    ).toEqual(original);
    expect(baseline.skills[0]?.content).toBe('Inspect tests');
    writeFileSync(f.skillFile, 'Inspect edge cases');
    expect(readGenerationSource(f, f.repository).sourceVersions).not.toEqual(
      baseline.sourceVersions,
    );
    expect(baseline.skills[0]?.content).toBe('Inspect tests');
    writeFileSync(f.skillFile, original[2]!);
    writeFileSync(f.specialistFile, `${original[0]}# byte-only drift\n`);
    expect(readGenerationSource(f, f.repository).sourceVersions).not.toEqual(
      baseline.sourceVersions,
    );
    writeFileSync(f.specialistFile, original[0]!);
    writeFileSync(join(f.global, 'specialists', 'extra.yaml'), 'name: Extra\n');
    expect(readGenerationSource(f, f.repository).sourceVersions).not.toEqual(
      baseline.sourceVersions,
    );
  });

  it('checks a fresh catalog and fails closed on missing models and implicit chains', async () => {
    const f = fixture();
    let refresh: boolean | undefined;
    f.agents.models = async (_repository, _settings, value) => {
      refresh = value;
      return Object.fromEntries(
        RUNTIMES.map((runtime) => [runtime, { error: null, models: [{ id: 'sonnet' }] }]),
      ) as Awaited<ReturnType<AgentsService['models']>>;
    };
    const available = await prepareGenerationModels(f, f.repository);
    expect(refresh).toBe(true);
    const loaded = f.config.load(f.repository);
    const specialist = loaded.specialists[0]!;
    expect(available(specialist, loaded)).toBe(true);
    for (const change of [
      { model: 'missing' },
      { model: null },
      { runtimeChain: 'chain' },
      { runtime: 'opencode' as Runtime, model: 'p/m' },
    ])
      expect(available({ ...specialist, ...change } as Specialist, loaded)).toBe(false);
    f.agents.isEnabled = () => false;
    expect(available(specialist, loaded)).toBe(false);
  });
});
