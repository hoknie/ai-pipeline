import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { AgentsService } from '../../src/feature/agents/services/index.ts';
import type { ConfigService } from '../../src/feature/swarm-config/services/index.ts';
import { RUNTIMES } from '../../src/feature/swarm-config/types/index.ts';
import type {
  ProbeExperiment,
  ProbeRunRequest,
  ProbeStore,
  RunCreated,
  RunState,
} from '../../src/feature/runs/types/index.ts';
import { transition } from '../../src/feature/runs/machine/index.ts';
import {
  AttemptStarter,
  type AttemptParts,
} from '../../src/feature/runs/services/effects/attempts.ts';
import type { EffectDependencies } from '../../src/feature/runs/services/effects/context.ts';
import { createBatch } from '../../src/feature/runs/services/probes/create-batch.ts';
import { verifyProbeLaunchDependencies } from '../../src/feature/runs/services/probes/admitted/dependencies.ts';
import { verifyPhysicalProbeInput } from '../../src/feature/runs/services/probes/admitted/physical-start.ts';
import { verifyMaterializedProbeInput } from '../../src/feature/runs/services/probes/admitted/materialized.ts';
import { run, step } from '../feature/runs/helpers.ts';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');

describe('automatic probes deferred behind the run queue', () => {
  it('checks actual runtime files even when original storage and skill paths were restored', () => {
    const directory = mkdtempSync(join(tmpdir(), 'aip-probe-materialized-'));
    try {
      const skills = join(directory, 'skills');
      mkdirSync(join(skills, 'verified'), { recursive: true });
      const actualSkill = join(skills, 'verified', 'SKILL.md');
      writeFileSync(actualSkill, 'original skill');
      const actualAttachment = join(directory, 'task.md');
      writeFileSync(actualAttachment, 'same');
      const input = {
        groupTitle: 'Group 1',
        split: false,
        provider: null,
        number: 1,
        skip: [],
        attachments: [{ id: 'a1', fileName: 'task.md', size: 4, mediaType: 'text/plain' }],
        attachmentDigests: { a1: digest('same') },
        skills: [
          {
            runtime: 'claude',
            name: 'verified',
            path: '/original/SKILL.md',
            digest: digest('original skill'),
          },
        ],
      };
      const actual = {
        runtime: 'claude',
        skills: ['verified'],
        skillDirectories: [skills],
        attachmentsDirectory: directory,
      };
      expect(() => verifyMaterializedProbeInput(input, actual)).not.toThrow();
      writeFileSync(actualAttachment, 'evil');
      expect(() => verifyMaterializedProbeInput(input, actual)).toThrow('materialized attachment');
      writeFileSync(actualAttachment, 'same');
      writeFileSync(actualSkill, 'modified copied skill');
      expect(() => verifyMaterializedProbeInput(input, actual)).toThrow('effective skill');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each(['attachment', 'skill'] as const)(
    'refuses changed %s bytes on resume before invoking an agent',
    async (changed) => {
      const directory = mkdtempSync(join(tmpdir(), 'aip-probe-issuance-'));
      try {
        const path = join(directory, 'SKILL.md');
        writeFileSync(path, 'original skill');
        const source = run(1, { id: 'source' });
        source.run.attachments = [
          { id: 'a1', fileName: 'task.md', size: 4, mediaType: 'text/plain' },
        ];
        let attachmentBytes = Buffer.from('same');
        const catalog = Object.fromEntries(
          RUNTIMES.map((runtime) => [runtime, { skills: [] as { name: string; file: string }[] }]),
        );
        catalog.claude!.skills.push({ name: 'verified', file: path });
        const runtimeFor = vi.fn();
        const dependencies = {
          agents: { catalog: () => catalog, runtimeFor } as unknown as AgentsService,
          config: { home: () => directory } as unknown as ConfigService,
          attachments: { materialize: vi.fn(), read: vi.fn(async () => attachmentBytes) },
        };
        const experiment: ProbeExperiment = {
          id: 'pr-one',
          repository: '/repo',
          pipeline: 'feature',
          sourceRun: 'source',
          sourceGroup: 'group-1',
          groupTitle: 'Group 1',
          split: false,
          task: 'task 1',
          baseCommit: 'abc',
          provider: null,
          skip: [],
          candidates: ['baseline', 'improved'],
          repetitions: 6,
          budget: { maxRuns: 12, maxTokens: null },
          planned: 12,
          stopped: null,
          stopReason: null,
          runs: [],
          pendingRuns: [],
          createdAt: 0,
          proposalPath: null,
          automatic: true,
          configs: { baseline: source.run.config, improved: source.run.config },
          input: {
            groupTitle: 'Group 1',
            split: false,
            provider: null,
            skip: [],
            number: 1,
            attachments: structuredClone(source.run.attachments),
            attachmentDigests: { a1: digest('same') },
            skills: [
              { name: 'verified', runtime: 'claude', path, digest: digest('original skill') },
            ],
          },
        };
        let saved = structuredClone(experiment);
        const store: ProbeStore = {
          load: () => structuredClone(saved),
          list: () => [structuredClone(saved)],
          save: (value) => {
            saved = structuredClone(value);
          },
          writeProposal: vi.fn(),
        };
        const records = new Map<string, RunState>([['source', source]]);
        const states = { lookup: (id: string) => records.get(id) };
        const createProbe = vi.fn(async (request: ProbeRunRequest) => {
          // Creation persists queued members, but a full/paused run queue has not dispatched them.
          const queued = run(1, {
            id: request.runId!,
            probeOf: 'source',
            attachments: request.attachments,
          });
          queued.run.variant = request.variant;
          queued.run.origin = 'experiment';
          queued.run.config = structuredClone(request.config!);
          records.set(queued.run.id, queued);
          return { runId: queued.run.id } as RunCreated;
        });
        await createBatch(
          { createProbe },
          states,
          experiment,
          [
            { candidate: 'baseline', repetition: 1 },
            { candidate: 'improved', repetition: 1 },
          ],
          source,
          () => store.save(experiment),
          (value) => verifyProbeLaunchDependencies(value, source, dependencies),
        );
        const queued = records.get(experiment.runs[0]!.runId)!;
        expect(queued.groups[0]!.attempts).toHaveLength(0);
        expect(createProbe).toHaveBeenCalledTimes(2);
        if (changed === 'attachment') attachmentBytes = Buffer.from('evil');
        else writeFileSync(path, 'modified skill');

        // Resume the waiting run: dispatch starts the attempt effect only now, after mutation.
        const effects = step(queued);
        expect(effects.some((effect) => effect.kind === 'start_attempt')).toBe(true);
        const apply = vi.fn(async (state: RunState, event: Parameters<typeof transition>[1]) => {
          transition(state, event, 2000);
        });
        const starter = new AttemptStarter(
          {
            ...dependencies,
            context: {
              apply,
              stopping: false,
              serial: async <T>(work: () => Promise<T>) => work(),
              save: vi.fn(),
            },
            verifyProbeInput: (state: RunState) =>
              verifyPhysicalProbeInput(state, store, states, dependencies),
          } as unknown as EffectDependencies,
          {} as AttemptParts,
        );
        await starter.start(queued, 'group-1', 1);
        expect(runtimeFor).not.toHaveBeenCalled();
        expect(dependencies.attachments.materialize).not.toHaveBeenCalled();
        expect(apply).toHaveBeenCalledWith(
          queued,
          expect.objectContaining({
            kind: 'attempt_exited',
            exit: expect.objectContaining({
              failure: {
                kind: 'spawn',
                message: expect.stringContaining(`pinned ${changed}`),
                probeInput: true,
              },
            }),
          }),
        );
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
});
