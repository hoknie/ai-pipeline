import { describe, expect, it, vi } from 'vitest';
import type { UnitScope } from '../../../../src/feature/runs/types/index.ts';
import { ArtifactService } from '../../../../src/feature/artifacts/services/artifacts.ts';
import { RunChecksService } from '../../../../src/feature/runs/services/verification/checks.ts';
import { WorkerTasks } from '../../../../src/feature/queue/services/worker/tasks.ts';
import { workerFixture } from './worker-fixture.ts';

const fields = [
  'runId',
  'groupId',
  'stepId',
  'unitId',
  'planRevision',
  'unitRevision',
  'inputRev',
  'attemptSeq',
  'generation',
  'admissionId',
] as const;

describe('single-unit worker mutation authorization', () => {
  it('accepts the exact assignment with the existing token', async () => {
    const h = workerFixture();
    await expect(h.report(h.scope)).resolves.toEqual({ recorded: true });
    expect(h.apply).toHaveBeenCalledOnce();
  });

  it.each(fields)('rejects a foreign %s before any write or effect', async (field) => {
    const h = workerFixture();
    const before = structuredClone(h.state);
    const header = { ...h.scope, [field]: typeof h.scope[field] === 'number' ? 999 : 'foreign' };
    await expect(h.report(header as UnitScope)).rejects.toThrow(/singleUnit/);
    expect(h.apply).not.toHaveBeenCalled();
    expect(h.state).toEqual(before);
  });

  it.each(['planRevision', 'unitRevision', 'inputRev'] as const)(
    'rejects missing %s',
    async (field) => {
      const h = workerFixture();
      const header = { ...h.scope } as Partial<UnitScope>;
      delete header[field];
      await expect(h.report(header as UnitScope)).rejects.toThrow(/singleUnit/);
      expect(h.apply).not.toHaveBeenCalled();
    },
  );

  it('rejects missing headers, expired tokens and revoked owners independently', async () => {
    const h = workerFixture();
    await expect(h.report(undefined)).rejects.toThrow(/singleUnit/);
    await expect(h.report(h.scope, 'expired')).rejects.toThrow(/expired/);
    h.group.singleUnit!.admissions[0]!.revoked = true;
    await expect(h.report(h.scope)).rejects.toThrow(/revoked/);
    expect(h.apply).not.toHaveBeenCalled();
  });

  it('keeps legacy worker calls without a header', async () => {
    const h = workerFixture();
    h.state.run.singleUnit = null;
    delete h.group.singleUnit;
    await expect(h.report(undefined)).resolves.toEqual({ recorded: true });
  });

  it('rejects artifacts before reading a path or writing storage', async () => {
    const h = workerFixture();
    const put = vi.fn();
    const publish = vi.fn();
    const artifacts = new ArtifactService({
      runs: h.dependencies,
      storages: [{ put }],
      publish: { runChanged: publish },
    } as never);
    await expect(
      artifacts.publish({ token: 'live-token', fileName: 'x.md', path: '/never-read' }),
    ).rejects.toThrow(/singleUnit/);
    expect(put).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('rejects a check before acquiring an executor or creating a receipt', async () => {
    const h = workerFixture();
    const supports = vi.fn();
    const checks = new RunChecksService({ ...h.dependencies, execution: { supports } } as never);
    await expect(
      checks.request({
        token: 'live-token',
        checkId: 'gate',
        singleUnit: { ...h.scope, inputRev: 'foreign' },
      }),
    ).rejects.toThrow(/singleUnit/);
    expect(supports).not.toHaveBeenCalled();
    expect(h.apply).not.toHaveBeenCalled();
    expect(h.state.verificationReceipts ?? []).toEqual([]);
  });

  it('rejects queue mutations before resolving or changing queue items', async () => {
    const h = workerFixture();
    const of = vi.fn();
    const tasks = new WorkerTasks({ runs: h.dependencies, store: { of } } as never);
    await expect(
      tasks.add({ token: 'live-token', pipeline: 'feature', task: 'task' }),
    ).rejects.toThrow(/singleUnit/);
    await expect(tasks.edit({ token: 'live-token', item: 'item', task: 'new' })).rejects.toThrow(
      /singleUnit/,
    );
    await expect(tasks.remove({ token: 'live-token', item: 'item' })).rejects.toThrow(/singleUnit/);
    expect(of).not.toHaveBeenCalled();
    expect(h.apply).not.toHaveBeenCalled();
  });
});
