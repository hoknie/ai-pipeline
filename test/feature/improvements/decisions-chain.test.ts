import { afterEach, expect, it } from 'vitest';
import { decisionsFixture } from './decisions-fixture.ts';

const fixtures: ReturnType<typeof decisionsFixture>[] = [];
afterEach(() => fixtures.splice(0).forEach((f) => f.database.close()));
function setup() {
  const f = decisionsFixture();
  fixtures.push(f);
  const state = f.services.state.show({ repository: '/project', id: 'one' }).state;
  const second = {
    ...state,
    id: 'two',
    entities: state.entities.map((e) => ({
      ...e,
      improvementId: 'two',
      ...(e.kind === 'proposal' ? { id: 'proposal-two' } : {}),
    })),
  };
  f.database
    .prepare('INSERT INTO improvements VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(
      'two',
      state.repository,
      state.pipeline,
      state.rev,
      state.stage,
      null,
      JSON.stringify(second),
    );
  const proposal = second.entities.find((e) => e.kind === 'proposal')!;
  f.database
    .prepare('INSERT INTO improvement_proposals VALUES (?, ?, ?, ?)')
    .run('proposal-two', 'two', proposal.experimentId, JSON.stringify(proposal));
  return f;
}
async function secondInput(f: ReturnType<typeof setup>) {
  const preview = await f.decisions.preview(
    { repository: '/project', proposalId: 'proposal-two' },
    f.context,
  );
  return {
    repository: '/project',
    proposalId: 'proposal-two',
    expectedRevision: preview.expectedRevision,
    previewDigest: preview.previewDigest,
    requestId: 'second',
    outcome: 'accepted' as const,
  };
}

it('two proposals against one managed base cannot both publish', async () => {
  const f = setup();
  const one = await f.input();
  const two = await secondInput(f);
  await f.decisions.decide(one, f.context);
  await expect(f.decisions.decide(two, f.context)).rejects.toThrow('version is stale');
  expect(f.services.state.show({ repository: '/project', id: 'two' }).state.stage).toBe(
    'awaiting_decision',
  );
  expect(f.decisions.active('/project')).toHaveLength(1);
});

it('a prepared duplicate cannot be promoted after rejection; authorized reset never reopens the rejected proposal', async () => {
  const f = setup();
  const one = await f.input();
  const refusal = await f.decisions.decide({ ...one, outcome: 'rejected' }, f.context);
  const two = await secondInput(f);
  await expect(f.decisions.decide(two, f.context)).rejects.toThrow('suppressed');
  await f.decisions.reset({ ...one, decisionId: refusal.id, requestId: 'reset' }, f.context);
  await f.decisions.decide(two, f.context);
  expect(f.services.state.show({ repository: '/project', id: 'one' }).state.stage).toBe('rejected');
  await expect(f.decisions.decide(one, f.context)).rejects.toThrow('conflict');
});

it('sequential exact ancestry permits a new overlay and only tip rollback', async () => {
  const f = setup();
  const one = await f.input();
  const first = await f.decisions.decide(one, f.context);
  const original = f.preview.getMockImplementation()!;
  f.preview.mockImplementation((binding) => ({
    ...original(binding),
    sourceVersions: { config: 'v1', [`managed:${first.id}`]: first.preview.after },
  }));
  const two = await secondInput(f);
  const second = await f.decisions.decide(two, f.context);
  await expect(
    f.decisions.rollback({ ...one, decisionId: first.id, requestId: 'undo-first' }, f.context),
  ).rejects.toThrow('no longer active');
  await f.decisions.rollback(
    { ...two, decisionId: second.id, requestId: 'undo-second' },
    f.context,
  );
  expect(f.decisions.active('/project').map((o) => o.decisionId)).toEqual([first.id]);
  await f.decisions.rollback({ ...one, decisionId: first.id, requestId: 'undo-first' }, f.context);
  expect(f.decisions.active('/project')).toEqual([]);
});

it('accepts a fresh physical base after drift without deleting accepted audit history', async () => {
  const f = setup();
  const first = await f.decisions.decide(await f.input(), f.context);
  const original = f.preview.getMockImplementation()!;
  f.preview.mockImplementation((binding) => ({
    ...original(binding),
    sourceVersions: { config: 'external-v2' },
  }));
  const second = await f.decisions.decide(await secondInput(f), f.context);
  expect(f.decisions.active('/project').map((entry) => entry.decisionId)).toEqual([
    first.id,
    second.id,
  ]);
  expect(f.services.state.show({ repository: '/project', id: 'one' }).state.stage).toBe('accepted');
  expect(f.services.state.show({ repository: '/project', id: 'two' }).state.stage).toBe('accepted');
});
