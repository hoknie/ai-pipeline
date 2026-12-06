import { afterEach, expect, it } from 'vitest';
import { decisionsFixture } from './decisions-fixture.ts';
import { ImprovementDecisionsRepository } from '../../../src/feature/improvements/repositories/decisions.ts';
import { DecisionPreviewsRepository } from '../../../src/feature/improvements/repositories/decision-previews.ts';
import { GenerationRepository } from '../../../src/feature/improvements/repositories/generation.ts';
import { ProbeIntentsRepository } from '../../../src/feature/improvements/repositories/probe-intents.ts';
import { decisionBinding } from '../../../src/feature/improvements/services/decisions/preview.ts';
import { publishDecision } from '../../../src/feature/improvements/services/decisions/publication.ts';
import { canonical } from '../../../src/feature/improvements/types/canonical.ts';

const fixtures: ReturnType<typeof decisionsFixture>[] = [];
afterEach(() => fixtures.splice(0).forEach((f) => f.database.close()));

it('rechecks durable receipt under the write lock before evaluating an obsolete proposal revision', async () => {
  const f = decisionsFixture();
  fixtures.push(f);
  const input = await f.input();
  const repository = new ImprovementDecisionsRepository(f.database);
  const probes = new ProbeIntentsRepository(f.database);
  const binding = decisionBinding(repository, f.services.state, probes, input);
  const first = await f.decisions.decide(input, f.context);
  const receipt = { ...first, id: 'lost-race-receipt', requestId: 'lost-race-request' };
  const fingerprint = canonical({
    action: 'accept',
    proposalId: input.proposalId,
    repository: input.repository,
    expectedRevision: input.expectedRevision,
    previewDigest: input.previewDigest,
    reason: null,
  });
  const result = publishDecision(
    {
      database: f.database,
      repository,
      probes,
      state: f.services.state,
      previews: new DecisionPreviewsRepository(f.database),
      generation: new GenerationRepository(f.database),
      editor: { preview: f.preview, verify: f.verify },
      comparison: { verify: f.comparison },
      authorization: { authorize: f.authorize, confirm: f.confirm },
      now: () => 101,
    },
    binding,
    receipt,
    fingerprint,
    'accepted',
  );
  expect(result).toEqual(first);
  expect(f.decisions.active('/project')).toHaveLength(1);
  expect(repository.request(receipt.requestId)?.receipt_id).toBe(first.id);
  expect(f.verify).toHaveBeenCalledTimes(1);
});
