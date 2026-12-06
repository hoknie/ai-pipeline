import { afterEach, expect, it } from 'vitest';
import { Database } from '../../../src/platform/sqlite/index.ts';
import { createImprovementsServices } from '../../../src/feature/improvements/services/index.ts';
import { canonical } from '../../../src/feature/improvements/types/canonical.ts';
import type { TerminalFact } from '../../../src/feature/improvements/types/index.ts';
import { command, events } from './fixtures.ts';
import { decisionsFixture } from './decisions-fixture.ts';

const databases: Database[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

it.each(['accepted', 'rejected'] as const)(
  'refuses a move before any write with an active %s decision',
  async (outcome) => {
    const database = new Database(':memory:');
    databases.push(database);
    const f = decisionsFixture(database);
    const input = await f.input();
    await f.decisions.decide({ ...input, outcome }, f.context);
    const snapshot = () =>
      database
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => ({
          table: row.name,
          rows: database.prepare(`SELECT * FROM ${row.name}`).all(),
        }));
    const before = snapshot();
    // No wrapping transaction: the refusal itself must precede every write.
    expect(() => f.services.repositoryMove.writeMove('/project', '/moved')).toThrow(
      'active improvement decisions',
    );
    expect(snapshot()).toEqual(before);
    expect(f.services.state.list({ repository: '/moved' }).total).toBe(0);
  },
);

it.each(['accepted', 'rejected'] as const)(
  'keeps historical %s receipts readable and control replayable at the moved scope',
  async (outcome) => {
    const database = new Database(':memory:');
    databases.push(database);
    const f = decisionsFixture(database);
    const input = await f.input();
    const original = await f.decisions.decide({ ...input, outcome }, f.context);
    const control = { ...input, decisionId: original.id, requestId: 'control' };
    const run =
      outcome === 'accepted'
        ? f.decisions.rollback.bind(f.decisions)
        : f.decisions.reset.bind(f.decisions);
    const receipt = await run(control, f.context);
    database.transaction(() => f.services.repositoryMove.writeMove('/project', '/moved'));
    expect(
      await f.decisions.show({ repository: '/moved', decisionId: original.id }, f.context),
    ).toEqual(original);
    expect(
      await f.decisions.show({ repository: '/moved', decisionId: receipt.id }, f.context),
    ).toEqual(receipt);
    expect(await run({ ...control, repository: '/moved' }, f.context)).toEqual(receipt);
    expect(
      await run({ ...control, repository: '/moved', requestId: 'new-control' }, f.context),
    ).toEqual(receipt);
    expect(original.preview.repository).toBe('/project');
    expect(receipt.preview.repository).toBe('/project');
    await expect(
      f.decisions.show({ repository: '/project', decisionId: original.id }, f.context),
    ).rejects.toThrow();
    f.authorize.mockRejectedValueOnce(new Error('Rights revoked'));
    await expect(run({ ...control, repository: '/moved' }, f.context)).rejects.toThrow(
      'Rights revoked',
    );
    expect(f.decisions.active('/moved')).toEqual([]);
  },
);

it('moves suppression, claims, state, entities, intents, replay journals and budget scope together', () => {
  const database = new Database(':memory:');
  databases.push(database);
  const services = createImprovementsServices({
    database,
    now: () => 100,
    policy: { resolve: () => ({ mode: 'automatic_probes', revision: 'policy' }) },
  });
  const facts: TerminalFact[] = ['a', 'b'].map((id) => ({
    id,
    rootId: id,
    repository: '/project',
    pipeline: 'build',
    step: 'review',
    origin: 'ordinary',
    reason: 'review_return',
    at: 95,
    evidenceRef: `event:${id}`,
  }));
  const policy = {
    repository: '/project',
    pipeline: 'build',
    windowMs: 100,
    threshold: 2,
    cooldownMs: 0,
  };
  services.detection.recordTerminal({ stream: 'reconcile:/project:build', watermark: 10, facts });
  const key = services.detection.selectPatterns(policy)[0]!.patternKey;
  const claim = services.detection.claim(key, policy)!;
  services.detection.resetRejection(key, { actor: 'operator', reason: 'explicit retry' });
  services.detection.reject(claim.id, 'still refused');
  const commands = events()
    .slice(0, 4)
    .map((event, index) => command(index + 1, event));
  commands[2] = {
    ...commands[2]!,
    intent: { id: 'handoff:hypothesis', kind: 'generation', payload: { repository: '/project' } },
  };
  commands.forEach((input) => services.state.record(input));
  const before = services.state.show({ repository: '/project', id: 'one' });
  const input = {
    id: 'one',
    repository: '/project',
    pipeline: 'build',
    patternId: 'pattern',
    facts: [],
  };
  const fingerprint = canonical(input);
  database
    .prepare('INSERT INTO improvement_analysis_dispatches VALUES (?, ?, ?, ?)')
    .run(
      'one',
      fingerprint,
      'completed',
      JSON.stringify({ id: 'one', fingerprint, status: 'completed' }),
    );
  database
    .prepare(
      `INSERT INTO improvement_agent_budgets (id, stage, attempt, repository, fingerprint, admitted_at, timeout_ms, reserved, reserved_tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      'one',
      'analysis',
      1,
      '/project',
      canonical([fingerprint, { guaranteed: true }]),
      90,
      10,
      1,
      100,
    );
  database.transaction(() => services.repositoryMove.writeMove('/project', '/moved'));
  const moved = services.state.show({ repository: '/moved', id: 'one' });
  expect(moved.state.entities).toEqual(
    before.state.entities.map((entity) => ({ ...entity, repository: '/moved' })),
  );
  for (const original of commands) {
    const event = structuredClone(original.event);
    if ('entity' in event) event.entity.repository = '/moved';
    expect(
      services.state.replay({
        ...original,
        repository: '/moved',
        event,
        ...(original.intent
          ? { intent: { ...original.intent, payload: { repository: '/moved' } } }
          : {}),
      })?.repository,
    ).toBe('/moved');
  }
  expect(services.state.list({ repository: '/project' }).total).toBe(0);
  const next = services.detection.selectPatterns({ ...policy, repository: '/moved' })[0]!;
  expect(next.patternKey).not.toBe(key);
  expect(next.status).toBe('rejected');
  expect(
    services.detection.claim(next.patternKey, { ...policy, repository: '/moved' }),
  ).toBeUndefined();
  expect(services.detection.claims()[0]).toMatchObject({
    id: claim.id,
    patternKey: next.patternKey,
    status: 'rejected',
    snapshot: {
      repository: '/moved',
      facts: facts.map((fact) => ({ ...fact, repository: '/moved' })),
    },
  });
  expect(services.agentBudget.reservations('/moved', 'one')).toHaveLength(1);
  expect(services.agentBudget.reservations('/project', 'one')).toEqual([]);
  expect(
    database.prepare('SELECT fingerprint FROM improvement_analysis_dispatches').get(),
  ).toMatchObject({ fingerprint: canonical({ ...input, repository: '/moved' }) });
  expect(database.prepare('SELECT fingerprint FROM improvement_agent_budgets').get()).toMatchObject(
    {
      fingerprint: canonical([canonical({ ...input, repository: '/moved' }), { guaranteed: true }]),
    },
  );
  expect(
    database.prepare('SELECT pattern_key FROM improvement_detection_resets').get(),
  ).toMatchObject({ pattern_key: next.patternKey });
  expect(database.prepare('SELECT entity_json FROM improvement_hypotheses').get()).toMatchObject({
    entity_json: expect.stringContaining('"repository":"/moved"'),
  });
  expect(database.prepare('SELECT intent_json FROM improvement_intents').get()).toMatchObject({
    intent_json: expect.stringContaining('"repository":"/moved"'),
  });
});
