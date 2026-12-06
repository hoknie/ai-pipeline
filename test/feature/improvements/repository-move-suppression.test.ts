import { afterEach, expect, it } from 'vitest';
import { GenerationRepository } from '../../../src/feature/improvements/repositories/generation.ts';
import { candidateSuppression } from '../../../src/feature/improvements/services/generation/suppression.ts';
import { decisionsFixture } from './decisions-fixture.ts';

const fixtures: ReturnType<typeof decisionsFixture>[] = [];
afterEach(() => fixtures.splice(0).forEach((fixture) => fixture.database.close()));

it.each(['pattern', 'operation'] as const)(
  'preserves reset refusal history after a repository move when matching by %s',
  async (match) => {
    const f = decisionsFixture();
    fixtures.push(f);
    const input = await f.input();
    const refusal = await f.decisions.decide({ ...input, outcome: 'rejected' }, f.context);
    const repository = new GenerationRepository(f.database);
    const state = f.services.state.show({ repository: '/project', id: 'one' }).state;
    const hypothesis = state.entities.find((entity) => entity.kind === 'hypothesis')!;
    const candidate = state.entities.find((entity) => entity.kind === 'candidate')!;
    const operation = candidate.provenance!.operation;
    expect(candidateSuppression(repository, hypothesis, 2, operation)).toEqual({
      blocked: true,
      previousDecisions: [refusal.id],
    });
    const reset = await f.decisions.reset(
      { ...input, decisionId: refusal.id, requestId: 'reset' },
      f.context,
    );
    const receipts = f.database.prepare('SELECT * FROM improvement_decision_receipts').all();
    const resets = f.database.prepare('SELECT * FROM improvement_suppression_resets').all();
    f.database.transaction(() => f.services.repositoryMove.writeMove('/project', '/moved'));

    // A future hypothesis can match either the pattern or the same operation.
    const movedHypothesis = f.services.state
      .show({ repository: '/moved', id: 'one' })
      .state.entities.find((entity) => entity.kind === 'hypothesis')!;
    const next = {
      ...movedHypothesis,
      id: 'future-hypothesis',
      patternId: match === 'pattern' ? movedHypothesis.patternId : 'another-pattern',
    };
    expect(
      candidateSuppression(repository, next, 2, match === 'operation' ? operation : undefined),
    ).toEqual({
      blocked: false,
      previousDecisions: [refusal.id],
    });
    expect(repository.suppressionHistory('["/project","build"]', hypothesis.patternId!)).toEqual(
      [],
    );
    expect(f.database.prepare('SELECT * FROM improvement_decision_receipts').all()).toEqual(
      receipts,
    );
    expect(f.database.prepare('SELECT * FROM improvement_suppression_resets').all()).toEqual(
      resets,
    );
    expect(
      await f.decisions.show({ repository: '/moved', decisionId: refusal.id }, f.context),
    ).toEqual(refusal);
    expect(
      await f.decisions.show({ repository: '/moved', decisionId: reset.id }, f.context),
    ).toEqual(reset);
  },
);
