import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { VerificationLogManifest } from '../../src/feature/artifacts/repositories/verification-log-manifest.ts';
import { harness, startRun, until } from './harness.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation, value, worker } from './managed-checks-helpers.ts';
import { CONFIG } from '../feature/runs/review/helpers.ts';
import type { ObservationsView } from '../../src/feature/runs/types/index.ts';
import { singleUnitScope } from '../../src/feature/runs/types/index.ts';

describe('observations over a real isolated daemon and fake agents', () => {
  it('hides the log reference when a sealed log loses a chunk without rerunning the check', async () => {
    const f = await executionFixture();
    const { h } = f;
    let client: Awaited<ReturnType<typeof worker>> | undefined;
    try {
      const { state, group, attempt, token } = await heldImplementation(h, 1, true);
      client = await worker(h, token);
      value(
        await client.call('request', {
          checkId: 'gate',
          singleUnit: singleUnitScope(state, group, attempt),
        }),
      );
      await f.finish(0, 0);
      await until(
        'sealed check receipt',
        () => state.verificationReceipts?.[0]?.status === 'passed',
      );
      await until('check released', () => f.releases === 1);
      const args = { runId: state.run.id, group: group.slug, attempt: attempt.seq };
      const available = (await h.call('run_observations', args)) as ObservationsView;
      const logRef = state.verificationReceipts![0]!.logRef;
      expect(available.references[0]).toMatchObject({ log: 'available', logRef });
      const manifestPath = join(h.state, 'verification-logs', state.run.id, logRef);
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as VerificationLogManifest;
      const chunk = new URL(manifest.chunks.stdout[0]!.uri);
      unlinkSync(chunk);

      const missing = (await h.call('run_observations', args)) as ObservationsView;
      expect(missing.references[0]).toMatchObject({ ref: 'receipt:0', log: 'unavailable' });
      expect(missing.references[0]).not.toHaveProperty('logRef');
      expect(missing.observations).toEqual(available.observations);
      expect(JSON.stringify(missing)).not.toContain(logRef);
      expect(JSON.stringify(missing)).not.toContain(chunk.href);
      expect(JSON.stringify(missing)).not.toContain(f.stdout);
      expect(await h.call('run_observations', args)).toEqual(missing);
      expect(existsSync(manifestPath)).toBe(true);
      expect(existsSync(chunk)).toBe(false);
      expect(f.starts).toBe(1);
    } finally {
      await client?.close();
      await h.close();
    }
  }, 30000);

  it('closes failed preparation without inventing a physical process or tool time', async () => {
    const h = await harness(CONFIG, { AIP_OPENCODE_BIN: '/missing/fake-opencode' });
    try {
      h.script({ plan: [{}], code: [{ noReport: true }] });
      const created = await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        task: 'No spawn telemetry',
        singleUnit: {
          v: 1,
          stepId: 'code',
          unitId: 'one',
          planRevision: 'p1',
          unitRevision: 'u1',
          inputRev: 'i1',
          budgetMs: 10000,
        },
        progressObservations: { v: 1 },
      });
      const state = h.running.application.services.runs.states.get(created.runId);
      await until('failed code preparation', () => state.groups[0]!.status === 'failed');
      await h.running.application.services.runs.engine.serial(async () => undefined);
      const a = state.groups[0]!.attempts.find((a) => a.stepId === 'code')!;
      const view = (await h.call('run_observations', {
        runId: created.runId,
        group: state.groups[0]!.slug,
        attempt: a.seq,
      })) as ObservationsView;
      expect(view.observations!.durations.prepare).toBeGreaterThanOrEqual(0);
      expect(view.observations!.durations.process).toBeUndefined();
      expect(view.observations!.events.some((e) => e.kind === 'process')).toBe(false);
      expect(view.unknownFields).toContain('process');
      expect(view.unknownFields).toContain('inference');
    } finally {
      await h.close();
    }
  }, 30000);

  it('collects physical boundaries with a frozen opt-in, preserves them on restart and reads without spawning', async () => {
    const h = await harness(CONFIG);
    try {
      h.script({ plan: [{}], code: [{ waitFor: h.gate('code'), noReport: true }], review: [{}] });
      const created = await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        task: 'Observe fake worker only',
        singleUnit: {
          v: 1,
          stepId: 'code',
          unitId: 'one',
          planRevision: 'p1',
          unitRevision: 'u1',
          inputRev: 'i1',
          budgetMs: 10000,
        },
        progressObservations: { v: 1 },
      });
      const state = h.running.application.services.runs.states.get(created.runId);
      const group = state.groups[0]!;
      await until('physical code telemetry', () =>
        group.attempts.some(
          (a) => a.stepId === 'code' && a.observations?.open.some((s) => s.kind === 'process'),
        ),
      );
      const a = group.attempts.find((a) => a.stepId === 'code')!;
      const scope = { runId: created.runId, group: group.slug, attempt: a.seq };
      const view = (await h.call('run_observations', scope)) as ObservationsView;
      expect(view.status).toBe('observed');
      expect(view.unknownFields).toContain('inference');
      expect(view.observations!.durations.prepare).toBeGreaterThanOrEqual(0);
      const snapshot = state.run.progressObservations;
      expect(snapshot?.enqueued?.epoch).toBeTruthy();
      const count = group.attempts.length;
      expect(await h.call('run_observations', scope)).toEqual(view);
      expect(group.attempts).toHaveLength(count);
      await expect(h.call('run_observations', { ...scope, group: 'foreign' })).rejects.toThrow(
        'scope',
      );
      await h.restart();
      const restored = (await h.call('run_observations', scope)) as ObservationsView;
      expect(restored.status).toBe('observed');
      expect(restored.observations!.durations.process).toBeGreaterThanOrEqual(0);
      const stopped = restored.observations!.events.findIndex((e) => e.kind === 'stop');
      const exited = restored.observations!.events.findIndex(
        (e) => e.kind === 'process' && e.boundary === 'end',
      );
      expect(stopped).toBeGreaterThanOrEqual(0);
      expect(exited).toBeGreaterThan(stopped);
      expect(
        h.running.application.services.runs.states.get(created.runId).run.progressObservations,
      ).toEqual(snapshot);
    } finally {
      await h.close();
    }
  }, 30000);
});
