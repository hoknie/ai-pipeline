import { describe, expect, it } from 'vitest';
import {
  createRun,
  checkedImplementationContinuation,
  type ImplementationContinuation,
  type NewRun,
  type SingleUnitDescriptor,
} from '../../../src/feature/runs/types/index.ts';
import { runsRequests } from '../../../src/presentation/ipc/contract/runs.ts';
import { validateRunInput } from '../../../src/feature/runs/services/requests/validate.ts';
import { emptyQueue, addItem } from '../../../src/feature/queue/types/index.ts';
import { config } from './helpers.ts';
import { CONFIG } from './review/helpers.ts';
import { temporaryStorage } from '../storage.ts';

const policy: ImplementationContinuation = {
  v: 1,
  automatic: true,
  attemptTimeoutMs: 2000,
  maxContinuations: 1,
  minAttemptMs: 1000,
  unitWallMs: 20000,
  unitTokens: 10000,
  stepWallMs: 30000,
  stepAgentMs: 8000,
  stepTokens: 20000,
};
const singleUnit: SingleUnitDescriptor = {
  v: 1,
  stepId: 'code',
  unitId: 'parser',
  planRevision: 'p7',
  unitRevision: 'u3',
  inputRev: 'i9',
  budgetMs: 5000,
};
const text = CONFIG.replace(
  '    feature:\n',
  '    feature:\n      continuation_envelope: { version: 1 }\n',
);

function input(patch: Partial<NewRun> = {}): NewRun {
  return {
    id: 'continuation1',
    repository: '/repo',
    pipeline: 'feature',
    number: 1,
    config: config(text),
    baseCommit: 'abc',
    dirtyWarning: false,
    now: 1000,
    split: false,
    groups: [{ title: 'Parser', task: 'Implement parser' }],
    singleUnit,
    implementationContinuation: policy,
    ...patch,
  };
}

describe('creation-only implementation continuation contract', () => {
  it.each<readonly [string, number | boolean]>([
    ['v', 2],
    ['automatic', 1],
    ['extra', true],
    ...(
      [
        'attemptTimeoutMs',
        'maxContinuations',
        'minAttemptMs',
        'unitWallMs',
        'unitTokens',
        'stepWallMs',
        'stepAgentMs',
        'stepTokens',
      ] as const
    ).flatMap((field) =>
      [-1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1].map((value) => [field, value] as const),
    ),
    ['minAttemptMs', 0],
    ['minAttemptMs', 2001],
    ['attemptTimeoutMs', 0],
  ])('rejects %s=%s with a field path at both boundaries', (field, value) => {
    const invalid = { ...policy, [field as string]: value } as ImplementationContinuation;
    expect(() => checkedImplementationContinuation(invalid, singleUnit, { version: 1 })).toThrow(
      /implementationContinuation\./,
    );
    expect(
      runsRequests[0].safeParse({
        method: 'run',
        params: {
          repository: '/repo',
          pipeline: 'feature',
          task: 'Parser',
          singleUnit,
          implementationContinuation: invalid,
        },
      }).success,
    ).toBe(false);
  });

  it('permits zero prohibitions but requires a useful positive attempt window', () => {
    const zero = {
      ...policy,
      automatic: false,
      maxContinuations: 0,
      unitWallMs: 0,
      unitTokens: 0,
      stepWallMs: 0,
      stepAgentMs: 0,
      stepTokens: 0,
    };
    expect(
      createRun(input({ implementationContinuation: zero })).run.implementationContinuation,
    ).toEqual(zero);
  });

  it.each([{ singleUnit: undefined }, { config: config(CONFIG) }, { skip: ['review'] }])(
    'rejects missing prerequisites in pre-ref validation and creation: %j',
    (patch) => {
      const request = input(patch);
      expect(() => createRun(request)).toThrow(/implementationContinuation|singleUnit.stepId/);
      expect(() =>
        validateRunInput(request.config, {
          repository: request.repository,
          pipeline: request.pipeline,
          task: 'Parser',
          singleUnit: request.singleUnit,
          implementationContinuation: request.implementationContinuation,
          skip: request.skip,
        }),
      ).toThrow(/implementationContinuation|singleUnit.stepId/);
    },
  );

  it('copies the policy and never derives it from P.3 or singleUnit', () => {
    const original = structuredClone(policy);
    const state = createRun(input({ implementationContinuation: original }));
    original.maxContinuations = 99;
    expect(state.run.implementationContinuation).toEqual(policy);
    expect(
      createRun(input({ implementationContinuation: undefined })).run.implementationContinuation,
    ).toBeNull();
    const legacy = createRun(
      input({
        singleUnit: undefined,
        implementationContinuation: undefined,
        config: config(CONFIG),
      }),
    );
    expect(legacy.run.implementationContinuation).toBeNull();
    expect(legacy.run.continuationEnvelope).toBeNull();
  });

  it('persists a frozen policy on insert only; legacy rows stay off after config replacement', () => {
    const store = temporaryStorage();
    try {
      const state = createRun(input());
      store.runs.saveRun(state);
      state.run.implementationContinuation = { ...policy, maxContinuations: 99 };
      state.run.config = config(CONFIG);
      store.runs.saveRun(state);
      expect(store.runs.loadRun(state.run.id)!.run.implementationContinuation).toEqual(policy);
      const legacy = createRun(
        input({
          id: 'legacy000001',
          config: config(CONFIG),
          singleUnit: undefined,
          implementationContinuation: undefined,
        }),
      );
      delete legacy.run.implementationContinuation;
      delete legacy.run.singleUnit;
      delete legacy.run.continuationEnvelope;
      store.runs.saveRun(legacy);
      legacy.run.config = config(text);
      legacy.run.implementationContinuation = policy;
      store.runs.saveRun(legacy);
      const reopened = store.runs.loadRun(legacy.run.id)!;
      expect(reopened.run.implementationContinuation).toBeNull();
      expect(reopened.run.continuationEnvelope).toBeNull();
      expect(reopened.run.singleUnit).toBeNull();
    } finally {
      store.database.close();
    }
  });

  it('round-trips the explicit creation request through queue storage without shared mutation', () => {
    const store = temporaryStorage();
    try {
      const queue = emptyQueue('/repo', 1000);
      const original = structuredClone(policy);
      const item = addItem(
        queue,
        { pipeline: 'feature', task: 'Parser', singleUnit, implementationContinuation: original },
        'item1',
        1000,
      );
      original.maxContinuations = 99;
      store.queues.saveQueue(queue);
      const reopened = store.queues.loadQueue('/repo')!;
      expect(item.implementationContinuation).toEqual(policy);
      expect(reopened.items[0]!.implementationContinuation).toEqual(policy);
      expect(reopened.items[0]!.singleUnit).toEqual(singleUnit);
    } finally {
      store.database.close();
    }
  });
});
