import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  saveProvenance,
  preservedProvenance,
} from '../../../src/feature/runs/services/effects/conversations/provenance.ts';
import type {
  EffectDependencies,
  Prepared,
} from '../../../src/feature/runs/services/effects/context.ts';
import { finish, group, run, runningAttempt, step } from './helpers.ts';
import { CONFIG } from './review/helpers.ts';
import { temporaryStorage } from '../storage.ts';
import type { Runtime } from '../../../src/feature/agents/types/index.ts';
import { ensureConversation } from '../../../src/feature/runs/services/effects/conversations/preflight.ts';
import { transition } from '../../../src/feature/runs/machine/index.ts';
import { singleUnitScope } from '../../../src/feature/runs/types/unit/scope.ts';
import { conversationFolder } from '../../../src/feature/runs/services/effects/conversations.ts';
import { checkpointHistory } from '../../../src/feature/runs/services/effects/conversations/history.ts';

function fixture() {
  const state = run(1, { configText: CONFIG });
  step(state);
  finish(state, 'done');
  state.run.continuationEnvelope = { version: 1 };
  state.run.singleUnit = {
    v: 1,
    stepId: 'code',
    unitId: 'parser',
    planRevision: 'p7',
    unitRevision: 'u3',
    inputRev: 'i9',
    budgetMs: 10000,
  };
  state.run.implementationContinuation = {
    v: 1,
    automatic: true,
    attemptTimeoutMs: 2000,
    maxContinuations: 1,
    minAttemptMs: 1000,
    unitWallMs: 20000,
    unitTokens: 10000,
    stepWallMs: 30000,
    stepAgentMs: 8000,
    stepTokens: 20000,
  };
  step(state, 2100);
  const attempt = runningAttempt(state);
  const specialist = structuredClone(
    state.run.config.specialists.find((s) => s.slug === attempt.specialist)!,
  );
  const deps = {
    config: { runtimeSettings: () => ({ opencode: { env: { SECRET: 'secret-material' } } }) },
    environment: { HOME: '/scoped', SECRET: 'secret-material' },
  } as unknown as EffectDependencies;
  const runtime = { name: attempt.runtime, executable: '/fake/runtime' } as Runtime;
  const prepared = {
    state,
    attempt,
    specialist,
    group: group(state),
    runtime,
    key: { run: state.run.id, group: group(state).slug, seq: attempt.seq },
  } as Prepared;
  return { prepared, deps };
}

describe('private implementation continuation provenance', () => {
  it('keeps the captured launch environment across proxy changes during async preparation', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'aip-p4-provenance-'));
    try {
      const { prepared, deps } = fixture();
      prepared.environment = {
        ...deps.environment,
        HTTPS_PROXY: 'http://captured',
        HTTP_PROXY: 'http://captured',
      };
      saveProvenance(deps, prepared, folder);
      await Promise.resolve();
      deps.network = {
        proxy: () => {
          throw new Error('must not reread the proxy');
        },
      } as unknown as EffectDependencies['network'];
      deps.environment = { HOME: '/changed-during-prepare' };
      expect(preservedProvenance(deps, prepared, folder)).toBe(true);
      const next = {
        ...prepared,
        environment: { ...prepared.environment, HTTPS_PROXY: 'http://next' },
      };
      expect(preservedProvenance(deps, next, folder)).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('uses the captured adapter settings rather than a later config read', () => {
    const folder = mkdtempSync(join(tmpdir(), 'aip-p4-provenance-'));
    try {
      const { prepared, deps } = fixture();
      prepared.runtimeSettings = structuredClone(prepared.state.run.config.runtimes);
      saveProvenance(deps, prepared, folder);
      const changed = {
        ...deps,
        config: { runtimeSettings: () => 'changed after prepare' },
      } as unknown as EffectDependencies;
      expect(preservedProvenance(changed, prepared, folder)).toBe(true);
      const other = structuredClone(prepared);
      other.runtimeSettings!.opencode.env = { CHANGED: 'different settings' };
      expect(preservedProvenance(changed, other, folder)).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('allows a new admission of the same exact unit and generation without reusing its old header', () => {
    const folder = mkdtempSync(join(tmpdir(), 'aip-p4-provenance-'));
    try {
      const { prepared, deps } = fixture();
      saveProvenance(deps, prepared, folder);
      const next = structuredClone(prepared.attempt);
      next.seq++;
      next.resumeSession = 'exact-session';
      prepared.group.attempts.push(next);
      const previous = prepared.group.singleUnit!.admissions[0]!;
      previous.exited = true;
      previous.revoked = true;
      prepared.group.singleUnit!.admissions.push({
        ...previous,
        attemptSeq: next.seq,
        admissionId: 'next-admission',
        exited: false,
        revoked: false,
      });
      next.input.singleUnit = singleUnitScope(prepared.state, prepared.group, next)!;
      expect(preservedProvenance(deps, { ...prepared, attempt: next }, folder)).toBe(true);
      next.input.singleUnit = prepared.attempt.input.singleUnit!;
      expect(preservedProvenance(deps, { ...prepared, attempt: next }, folder)).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
  it('requires its exact assignment and effective permissions/options without exposing secrets', () => {
    const folder = mkdtempSync(join(tmpdir(), 'aip-p4-provenance-'));
    try {
      const { prepared, deps } = fixture();
      expect(preservedProvenance(deps, prepared, folder)).toBe(false);
      saveProvenance(deps, prepared, folder);
      expect(preservedProvenance(deps, prepared, folder)).toBe(true);
      const stored = readFileSync(join(folder, '.aip-provenance'), 'utf8');
      expect(stored).not.toContain('secret-material');
      for (const field of ['unitId', 'planRevision', 'unitRevision', 'inputRev'] as const) {
        const original = prepared.state.run.singleUnit![field];
        prepared.state.run.singleUnit![field] = 'foreign';
        expect(preservedProvenance(deps, prepared, folder)).toBe(false);
        prepared.state.run.singleUnit![field] = original;
      }
      prepared.specialist.allowCommands.push('new permission');
      expect(preservedProvenance(deps, prepared, folder)).toBe(false);
      prepared.specialist.allowCommands.pop();
      prepared.attempt.resumeSession = 'exact-id';
      prepared.attempt.model = 'changed';
      saveProvenance(deps, prepared, folder);
      expect(readFileSync(join(folder, '.aip-provenance'), 'utf8')).toBe(stored);
      expect(preservedProvenance(deps, prepared, folder)).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('does not transfer proof across runtime, provider, generation, group or environment', () => {
    const folder = mkdtempSync(join(tmpdir(), 'aip-p4-provenance-'));
    try {
      const { prepared, deps } = fixture();
      saveProvenance(deps, prepared, folder);
      for (const mutate of [
        (p: Prepared) => {
          p.attempt.runtime = 'claude';
        },
        (p: Prepared) => {
          p.attempt.provider = 'other';
        },
        (p: Prepared) => {
          p.attempt.generation = (p.attempt.generation ?? 0) + 1;
        },
        (p: Prepared) => {
          p.group.slug = 'other';
        },
      ]) {
        const copy = structuredClone(prepared);
        mutate(copy);
        expect(preservedProvenance(deps, copy, folder)).toBe(false);
      }
      expect(
        preservedProvenance({ ...deps, environment: { HOME: '/other' } }, prepared, folder),
      ).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('keeps its private proof valid after two persisted reloads and reordered environment keys', () => {
    const folder = mkdtempSync(join(tmpdir(), 'aip-p4-provenance-'));
    const store = temporaryStorage();
    try {
      const { prepared, deps } = fixture();
      saveProvenance(deps, prepared, folder);
      let state = prepared.state;
      for (let restart = 0; restart < 2; restart++) {
        store.runs.saveRun(state);
        state = store.runs.loadRun(state.run.id)!;
        const restored = {
          ...prepared,
          state,
          group: group(state),
          attempt: runningAttempt(state),
          specialist: Object.fromEntries(
            Object.entries(prepared.specialist).reverse(),
          ) as Prepared['specialist'],
        };
        const reordered = {
          ...deps,
          environment: Object.fromEntries(Object.entries(deps.environment).reverse()),
        };
        expect(preservedProvenance(reordered, restored, folder)).toBe(true);
      }
    } finally {
      store.database.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('rejects a foreign attempt header or adapter executable, and never overwrites its baseline', () => {
    const folder = mkdtempSync(join(tmpdir(), 'aip-p4-provenance-'));
    try {
      const { prepared, deps } = fixture();
      saveProvenance(deps, prepared, folder);
      const stored = readFileSync(join(folder, '.aip-provenance'), 'utf8');
      saveProvenance(deps, prepared, folder);
      for (const field of [
        'runId',
        'groupId',
        'stepId',
        'unitId',
        'planRevision',
        'unitRevision',
        'inputRev',
        'admissionId',
      ] as const) {
        const header = prepared.attempt.input.singleUnit!;
        const before = header[field];
        header[field] = 'foreign';
        expect(preservedProvenance(deps, prepared, folder)).toBe(false);
        header[field] = before;
      }
      const runtime = { ...prepared.runtime, executable: '/different/runtime' };
      expect(preservedProvenance(deps, { ...prepared, runtime }, folder)).toBe(false);
      prepared.specialist.allowCommands.push('new permission');
      expect(() => saveProvenance(deps, prepared, folder)).toThrow();
      expect(readFileSync(join(folder, '.aip-provenance'), 'utf8')).toBe(stored);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it.each(['missing', 'truncated'] as const)(
    'rebuilds %s history as full input with the refreshed exact header',
    async (kind) => {
      const directory = mkdtempSync(join(tmpdir(), 'aip-p4-history-'));
      try {
        const { prepared, deps } = fixture();
        prepared.state.run.repository = directory;
        const source = structuredClone(prepared.attempt);
        source.sessionId = 'exact-session';
        source.status = 'failed';
        source.reason = { kind: 'timeout' };
        const previous = prepared.group.singleUnit!.admissions[0]!;
        previous.exited = true;
        previous.revoked = true;
        prepared.attempt.seq++;
        prepared.key.seq = prepared.attempt.seq;
        prepared.group.singleUnit!.admissions.push({
          ...previous,
          attemptSeq: prepared.attempt.seq,
          admissionId: 'resumed-admission',
          exited: false,
          revoked: false,
        });
        prepared.attempt.input.singleUnit = singleUnitScope(
          prepared.state,
          prepared.group,
          prepared.attempt,
        )!;
        prepared.group.attempts.push(source);
        prepared.group.attempts.sort((a, b) => a.seq - b.seq);
        prepared.attempt.generation = source.generation;
        prepared.attempt.resumeSession = source.sessionId;
        prepared.attempt.input.continuation = {
          generation: source.generation!,
          afterSeq: source.seq,
          strategyChanged: false,
        };
        prepared.attempt.input.prompt = '';
        const runtime = {
          ...prepared.runtime,
          canResume: () => kind === 'truncated',
          historyFingerprint: () => 'changed',
        };
        prepared.runtime = runtime;
        const folder = conversationFolder(prepared.state, prepared.group.slug, prepared.attempt)!;
        // Persist provenance for the old generation and a checkpoint of the old bytes.
        prepared.attempt.resumeSession = null;
        saveProvenance(deps, prepared, folder);
        checkpointHistory(
          { ...runtime, historyFingerprint: () => 'original' },
          folder,
          'exact-session',
          source.seq,
        );
        prepared.attempt.resumeSession = 'exact-session';
        const before = structuredClone(prepared.group.singleUnit);
        await ensureConversation(
          {
            apply: async (_state, event) => {
              transition(prepared.state, event, 2200);
            },
          } as EffectDependencies['context'],
          prepared,
          deps,
        );
        expect(prepared.attempt.resumeSession).toBeNull();
        expect(prepared.attempt.generation).toBe(prepared.attempt.seq);
        expect(prepared.attempt.input.prompt).toContain(prepared.group.task);
        expect(prepared.attempt.input.continuation).toBeUndefined();
        expect(prepared.attempt.input.continuationEnvelope!.provenance.mode).toBe('full');
        expect(prepared.attempt.input.singleUnit).toEqual(
          singleUnitScope(prepared.state, prepared.group, prepared.attempt),
        );
        expect(prepared.group.singleUnit!.spentMs).toBe(before!.spentMs);
        for (const field of ['unitId', 'planRevision', 'unitRevision', 'inputRev'] as const)
          expect(prepared.group.singleUnit![field]).toBe(before![field]);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
});
