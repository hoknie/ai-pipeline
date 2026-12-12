import { describe, expect, it } from 'vitest';
import { addItem, emptyQueue } from '../../../../src/feature/queue/types/index.ts';
import { fields } from '../../../../src/feature/queue/services/target/fields.ts';
import { temporaryStorage } from '../../storage.ts';

describe('single-unit queue transport storage', () => {
  it('retains the authored descriptor before the queue starts its run', () => {
    const storage = temporaryStorage();
    try {
      const queue = emptyQueue('/repo', 1);
      const singleUnit = {
        v: 1 as const,
        stepId: 'code',
        unitId: 'parser',
        planRevision: 'p7',
        unitRevision: 'u3',
        inputRev: 'i9',
        budgetMs: 10_000,
      };
      const request = { pipeline: 'feature', task: 'implement parser', singleUnit };
      const item = addItem(queue, fields(request), 'queued-unit', 1);
      expect(item.singleUnit).toEqual(singleUnit);
      expect(item.singleUnit).not.toBe(singleUnit);
      storage.queues.saveQueue(queue);
      expect(storage.queues.loadQueue('/repo')?.items[0]?.singleUnit).toEqual(singleUnit);
    } finally {
      storage.database.close();
    }
  });

  it('keeps legacy queue items without a unit descriptor', () => {
    const storage = temporaryStorage();
    try {
      const queue = emptyQueue('/repo', 1);
      addItem(queue, fields({ pipeline: 'feature', task: 'legacy task' }), 'queued-legacy', 1);
      storage.queues.saveQueue(queue);
      expect(storage.queues.loadQueue('/repo')?.items[0]).not.toHaveProperty('singleUnit');
    } finally {
      storage.database.close();
    }
  });
});
