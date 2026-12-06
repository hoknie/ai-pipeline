import { afterEach, expect, it } from 'vitest';
import { decisionsFixture } from './decisions-fixture.ts';
import { invalid, conflict } from '../../../src/platform/errors/index.ts';

const fixtures: ReturnType<typeof decisionsFixture>[] = [];
const setup = () => {
  const f = decisionsFixture();
  fixtures.push(f);
  return f;
};
afterEach(() => fixtures.splice(0).forEach((f) => f.database.close()));

it('rejects the exact shown proposal after projection and comparison become unavailable', async () => {
  const f = setup();
  const input = await f.input();
  f.stale();
  f.preview.mockImplementation(() => {
    throw new Error('Invalid project YAML');
  });
  f.comparison.mockRejectedValue(new Error('Comparison unavailable'));
  const reread = await f.decisions.preview(input, f.context);
  expect(reread.previewDigest).toBe(input.previewDigest);
  await f.decisions.decide({ ...input, outcome: 'rejected', reason: 'declined' }, f.context);
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.decisions.active('/project')).toEqual([]);
  expect(f.services.state.show({ repository: '/project', id: 'one' }).state.stage).toBe('rejected');
});

it.each(['off', 'proposals', 'broken'] as const)(
  'reject remains terminal with %s policy',
  async (mode) => {
    const f = setup();
    const input = await f.input();
    if (mode === 'broken')
      f.policy.mockImplementation(() => {
        throw new Error('Invalid policy');
      });
    else f.policy.mockReturnValue({ mode, revision: 'new-policy' });
    await f.decisions.decide({ ...input, outcome: 'rejected' }, f.context);
    expect(f.services.state.show({ repository: '/project', id: 'one' }).state.stage).toBe(
      'rejected',
    );
  },
);

it('a never-viewed invalid projection is explicitly rejection-only, not a bypass for accept', async () => {
  const f = setup();
  f.preview.mockImplementation(() => {
    throw new Error('Stale');
  });
  const input = await f.input();
  const shown = await f.decisions.preview(input, f.context);
  expect(shown.rejectionOnly).toBe(true);
  await expect(f.decisions.decide(input, f.context)).rejects.toThrow('Stale');
  await f.decisions.decide({ ...input, outcome: 'rejected' }, f.context);
  expect(f.decisions.active('/project')).toEqual([]);
});

it('does not leak an asynchronously prepared preview if read rights were revoked', async () => {
  const f = setup();
  f.authorize.mockResolvedValueOnce({ actor: 'operator' });
  f.authorize.mockRejectedValueOnce(new Error('Rights revoked'));
  await expect(f.input()).rejects.toThrow('Rights revoked');
  expect(
    f.database.prepare('SELECT COUNT(*) AS n FROM improvement_decision_previews').get(),
  ).toMatchObject({ n: 0 });
});

it('replay still requires current authorization and does not reconsume human consent', async () => {
  const f = setup();
  const input = await f.input();
  const receipt = await f.decisions.decide(input, f.context);
  f.authorize.mockRejectedValueOnce(new Error('Session revoked'));
  await expect(f.decisions.decide(input, f.context)).rejects.toThrow('Session revoked');
  expect(await f.decisions.decide(input, f.context)).toEqual(receipt);
  expect(f.confirm).toHaveBeenCalledTimes(1);
});

it('reopens the saved rejection-only card without a retained probe plan and checks read rights', async () => {
  const f = setup();
  const input = await f.input();
  f.database.exec('DELETE FROM improvement_probe_intents');
  const shown = await f.decisions.preview(input, f.context);
  expect(shown).toMatchObject({
    previewDigest: input.previewDigest,
    rejectionOnly: true,
    staleReason: 'improvements.evidence: Verified proposal evidence unavailable',
  });
  f.authorize.mockRejectedValueOnce(new Error('Rights revoked'));
  await expect(f.decisions.preview(input, f.context)).rejects.toThrow('Rights revoked');
  await expect(f.decisions.decide(input, f.context)).rejects.toThrow('evidence');
  await f.decisions.decide({ ...input, outcome: 'rejected' }, f.context);
  expect(f.decisions.active('/project')).toEqual([]);
});

it.each([
  [
    invalid(
      'improvements.config_invalid',
      'Configuration is invalid (swarm.pipelines.build.steps[0].specialist)',
    ),
    'improvements.config_invalid: Configuration is invalid (swarm.pipelines.build.steps[0].specialist)',
  ],
  [
    conflict('improvements.source_stale', 'PRIVATE YAML'),
    'improvements.source_stale: Configuration sources changed; your edits were preserved',
  ],
  [
    new Error('PRIVATE YAML'),
    'improvements.verification_unavailable: The candidate cannot be verified for publication',
  ],
])(
  'shows safe diagnostics for failed validation without the private snapshot',
  async (error, reason) => {
    const f = setup();
    f.preview.mockImplementation(() => {
      throw error;
    });
    const input = await f.input();
    expect(await f.decisions.preview(input, f.context)).toMatchObject({ staleReason: reason });
  },
);

it.each([
  ['finished', 'experiment is unfinished'],
  ['allChecksKnown', 'checks are unknown'],
  ['allPairsStrictlyBetter', 'safe strict advantage is not proven'],
] as const)('explains recommendation failure: %s', async (field, reason) => {
  const f = setup();
  f.comparison.mockResolvedValue({ ...(await f.comparison()), [field]: false });
  const input = await f.input();
  expect((await f.decisions.preview(input, f.context)).staleReason).toContain(reason);
});
