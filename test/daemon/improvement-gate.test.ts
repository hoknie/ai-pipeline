import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestSchema, type Request } from '../../src/presentation/ipc/contract/index.ts';
import { Publisher } from '../../src/presentation/ipc/publisher.ts';
import { Snapshots } from '../../src/presentation/ipc/snapshots.ts';
import { harness, type Harness } from './harness.ts';

let current: Harness | undefined;
afterEach(async () => {
  await current?.close();
  current = undefined;
});

const proof = {
  sessionId: 'saved-session',
  expiresAt: 9_999_999_999_999,
  signature: 'a'.repeat(64),
};
const operations = [
  ['improvement_settings_get', { scope: 'global' }],
  ['improvement_settings_get', { scope: 'project', repository: 'project' }],
  [
    'improvement_settings_set',
    { scope: 'global', expectedRevision: 'old', patch: { mode: 'off' } },
  ],
  [
    'improvement_settings_set',
    { scope: 'project', repository: 'project', expectedRevision: 'old', patch: { mode: 'off' } },
  ],
  ['improvement_list', { repository: 'project' }],
  ['improvement_show', { repository: 'project', id: 'saved-or-missing' }],
  ['improvement_cancel', { repository: 'project', id: 'saved-or-missing' }],
  ['improvement_pause', { repository: 'project', id: 'saved-or-missing', expectedRevision: 1 }],
  ['improvement_decision_preview', { repository: 'project', proposalId: 'saved-or-missing' }],
  ['improvement_decision_history', { repository: 'project', proposalId: 'saved-or-missing' }],
  [
    'improvement_decision_request',
    {
      repository: 'project',
      proposalId: 'saved-or-missing',
      action: 'accept',
      expectedRevision: 1,
      previewDigest: 'saved',
      requestId: 'saved',
    },
  ],
  ['improvement_decision_pending', { confirmationId: 'previously-issued' }],
  ['improvement_decision_confirm', { confirmationId: 'previously-issued', localProof: proof }],
] as const;

function records(h: Harness) {
  const db = h.running.application.database;
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'improvement%' ORDER BY name",
    )
    .all() as { name: string }[];
  return tables.map(({ name }) => [name, db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]);
}

describe('disabled daemon improvement boundary', () => {
  it.each(operations)(
    'refuses %s before reading its target or applying effects',
    async (method, params) => {
      const h = (current = await harness(undefined, { EXPERIMENTAL_IMPROVEMENTS: '0' }));
      const before = records(h);
      const resolve = vi.spyOn(h.running.application.services.registry, 'resolve');
      for (const repository of [h.repo, '/missing/private/project']) {
        const request: Request = requestSchema.parse({
          method,
          params: { ...params, ...('repository' in params ? { repository } : {}) },
        });
        await expect(h.call(request.method, request.params)).rejects.toThrow(
          /^Improvements are disabled$/,
        );
      }
      expect(resolve).not.toHaveBeenCalled();
      expect(records(h)).toEqual(before);
    },
  );

  it('never publishes experimental events even when a publication port is invoked', async () => {
    const h = (current = await harness(undefined, { EXPERIMENTAL_IMPROVEMENTS: '0' }));
    const services = h.running.application.services;
    const publisher = new Publisher(services, new Snapshots(services));
    const messages: string[] = [];
    const unsubscribe = publisher.subscribe((line) => messages.push(line));
    try {
      publisher.ports().improvements.changed();
      expect(messages.map((line) => JSON.parse(line).event)).not.toContain('improvements');
    } finally {
      unsubscribe();
    }
  });
});
