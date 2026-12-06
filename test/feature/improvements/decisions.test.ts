import { afterEach, expect, it } from 'vitest';
import { decisionsFixture } from './decisions-fixture.ts';
import { GenerationRepository } from '../../../src/feature/improvements/repositories/generation.ts';
import { candidateSuppression } from '../../../src/feature/improvements/services/generation/suppression.ts';

const fixtures: ReturnType<typeof decisionsFixture>[] = [];
const setup = () => {
  const f = decisionsFixture();
  fixtures.push(f);
  return f;
};
afterEach(() => fixtures.splice(0).forEach((f) => f.database.close()));

it('commits overlay, immutable decision and receipt together; both replay keys preserve first author', async () => {
  const f = setup();
  const input = await f.input();
  const first = await f.decisions.decide(input, f.context);
  expect(f.services.state.show({ repository: '/project', id: 'one' }).state.stage).toBe('accepted');
  expect(f.decisions.active('/project')).toMatchObject([
    { decisionId: first.id, tree: { version: 'new' } },
  ]);
  expect(await f.decisions.decide(input, f.context)).toEqual(first);
  expect(await f.decisions.decide({ ...input, requestId: 'another' }, f.context)).toEqual(first);
  expect(f.confirm).toHaveBeenCalledTimes(1);
  expect(f.authorize).toHaveBeenCalledTimes(5);
  await expect(f.decisions.decide({ ...input, outcome: 'rejected' }, f.context)).rejects.toThrow(
    'conflict',
  );
});

it.each(['finished', 'allPairsStrictlyBetter', 'allChecksKnown'] as const)(
  'blocks direct accept when comparison %s is false',
  async (field) => {
    const f = setup();
    const input = await f.input();
    const result = await f.comparison();
    f.comparison.mockResolvedValue({ ...result, [field]: false });
    await expect(f.decisions.decide(input, f.context)).rejects.toThrow('recommendation');
    expect(f.decisions.active('/project')).toEqual([]);
  },
);

it.each([
  { decisivePairs: 5 },
  { pValue: 0.05 },
  { outcome: 'unsafe' as const },
  { outcome: 'insufficient' as const },
  { winner: null },
  { comparisonRef: 'forged' },
])('blocks invalid comparison %j', async (changed) => {
  const f = setup();
  const input = await f.input();
  f.comparison.mockResolvedValue({ ...(await f.comparison()), ...changed });
  await expect(f.decisions.decide(input, f.context)).rejects.toThrow('recommendation');
  expect(f.services.state.show({ repository: '/project', id: 'one' }).state.stage).toBe(
    'awaiting_decision',
  );
});

it('storage failure rolls back machine, receipt and overlay with no false accepted', async () => {
  const f = setup();
  const input = await f.input();
  f.database.exec(
    "CREATE TRIGGER fail_overlay BEFORE INSERT ON improvement_active_overlays BEGIN SELECT RAISE(ABORT, 'disk failure'); END",
  );
  await expect(f.decisions.decide(input, f.context)).rejects.toThrow('disk failure');
  expect(f.services.state.show({ repository: '/project', id: 'one' }).state.stage).toBe(
    'awaiting_decision',
  );
  expect(
    f.database.prepare('SELECT COUNT(*) AS n FROM improvement_decision_receipts').get(),
  ).toMatchObject({ n: 0 });
});

it('revalidates actual sources at commit and requires independent human consent', async () => {
  const f = setup();
  const input = await f.input();
  f.confirm.mockRejectedValueOnce(new Error('No human confirmation'));
  await expect(f.decisions.decide(input, f.context)).rejects.toThrow('human');
  f.stale();
  await expect(f.decisions.decide(input, f.context)).rejects.toThrow('stale');
  expect(f.decisions.active('/project')).toEqual([]);
});

it('rolls back once, retains accepted history and never reapplies a late accept', async () => {
  const f = setup();
  const input = await f.input();
  const accepted = await f.decisions.decide(input, f.context);
  const control = { ...input, decisionId: accepted.id, requestId: 'rollback' };
  const rollback = await f.decisions.rollback(control, f.context);
  expect(f.decisions.active('/project')).toEqual([]);
  expect(await f.decisions.rollback(control, f.context)).toEqual(rollback);
  expect(await f.decisions.decide(input, f.context)).toEqual(accepted);
  expect(f.decisions.active('/project')).toEqual([]);
  expect(f.services.state.show({ repository: '/project', id: 'one' }).state.stage).toBe('accepted');
});

it('reject atomically suppresses; duplicate roots do not satisfy threshold and reset preserves refusal', async () => {
  const f = setup();
  const input = await f.input();
  const rejected = await f.decisions.decide(
    { ...input, outcome: 'rejected', reason: 'not now' },
    f.context,
  );
  const state = f.services.state.show({ repository: '/project', id: 'one' }).state;
  const hypothesis = state.entities.find((e) => e.kind === 'hypothesis')!;
  const repository = new GenerationRepository(f.database);
  const check = (roots: string[]) =>
    candidateSuppression(repository, { ...hypothesis, evidenceRootIds: roots }, 2);
  expect(check(['new', 'new']).blocked).toBe(true);
  expect(check(['new', 'new-two']).blocked).toBe(false);
  await f.decisions.reset({ ...input, decisionId: rejected.id, requestId: 'reset' }, f.context);
  expect(check(['root-a', 'root-b']).blocked).toBe(false);
  expect(f.services.state.show({ repository: '/project', id: 'one' }).state.stage).toBe('rejected');
  await expect(f.decisions.decide(input, f.context)).rejects.toThrow('conflict');
});

it('concurrent same consent yields one receipt; accept/reject cannot both win', async () => {
  const f = setup();
  const input = await f.input();
  const results = await Promise.all([
    f.decisions.decide(input, f.context),
    f.decisions.decide({ ...input, requestId: 'double' }, f.context),
  ]);
  expect(results[0]).toEqual(results[1]);
  const rows = f.database.prepare('SELECT COUNT(*) AS n FROM improvement_decision_receipts').get();
  expect(rows).toMatchObject({ n: 1 });
});

it('rejects the displayed revision after experiment evidence is lost, but never accepts it', async () => {
  const f = setup();
  const input = await f.input();
  f.database.exec('DELETE FROM improvement_probe_intents');
  await expect(f.decisions.decide(input, f.context)).rejects.toThrow('evidence');
  expect(await f.decisions.rejectionPreview(input, f.context)).toMatchObject({
    previewDigest: input.previewDigest,
    expectedRevision: input.expectedRevision,
  });
  await expect(
    f.decisions.rejectionPreview(
      { ...input, expectedRevision: input.expectedRevision + 1 },
      f.context,
    ),
  ).rejects.toThrow('stale');
  f.authorize.mockRejectedValueOnce(new Error('Rights revoked'));
  await expect(f.decisions.rejectionPreview(input, f.context)).rejects.toThrow('Rights revoked');
  const receipt = await f.decisions.decide(
    { ...input, outcome: 'rejected', reason: 'Evidence no longer available' },
    f.context,
  );
  expect(receipt.action).toBe('reject');
  expect(f.decisions.active('/project')).toEqual([]);
  expect(await f.decisions.history(input, f.context)).toEqual([receipt]);
  expect(
    await f.decisions.decide({ ...input, outcome: 'rejected', reason: receipt.reason }, f.context),
  ).toEqual(receipt);
  expect(f.comparison).toHaveBeenCalledTimes(1);
});

it('keeps committed receipts readable and replayable when the probe plan is no longer retained', async () => {
  const f = setup();
  const input = await f.input();
  const receipt = await f.decisions.decide(input, f.context);
  f.database.exec('DELETE FROM improvement_probe_intents');
  expect(await f.decisions.decide(input, f.context)).toEqual(receipt);
  expect(await f.decisions.history(input, f.context)).toEqual([receipt]);
  expect(
    await f.decisions.show({ repository: input.repository, decisionId: receipt.id }, f.context),
  ).toEqual(receipt);
  expect(f.confirm).toHaveBeenCalledTimes(1);
  const rollback = await f.decisions.rollback(
    { ...input, decisionId: receipt.id, requestId: 'rollback-without-plan' },
    f.context,
  );
  expect(rollback.action).toBe('rollback');
  expect(f.decisions.active('/project')).toEqual([]);
});
