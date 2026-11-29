import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Candidate, Hypothesis } from '../../../src/feature/improvements/types/entities.ts';
import { canonical } from '../../../src/feature/improvements/types/canonical.ts';
import {
  buildCandidateSnapshots,
  verifyCandidateSnapshots,
} from '../../../src/feature/improvements/services/generation/snapshots.ts';
import { validateEntity } from '../../../src/feature/improvements/services/validate.ts';
import { improvementEntitySchema } from '../../../src/presentation/ipc/contract/improvements/state.ts';
import { entity, state } from './fixtures.ts';
import { generationFixture } from './generation-fixture.ts';
import {
  candidateDigest,
  materializeImprovementCandidate,
  parseYaml,
  replayImprovementCandidate,
} from '../../../src/feature/swarm-config/services/index.ts';

function materialized(operation = { kind: 'additional_prompt' as const, text: 'after' }) {
  return materializeImprovementCandidate({
    tree: parseYaml(
      `swarm:
  specialists:
    reviewer: { name: Reviewer, skills: [old] }
  pipelines:
    build:
      steps:
        - { id: review, specialist: reviewer, additional_prompt: before }
        - { id: other, specialist: reviewer }
`,
      'test',
    ),
    pipeline: 'build',
    step: 'review',
    operation,
    skills: ['old', 'review'].map((name) => ({
      name,
      runtime: 'claude',
      path: `/skills/${name}`,
      content: 'Instructions',
      digest: candidateDigest('Instructions'),
    })),
    modelAvailable: () => true,
  });
}

function candidate(): Candidate {
  return {
    ...(entity('candidate', 5) as Candidate),
    ...buildCandidateSnapshots(materialized().baseSnapshot, materialized().resultSnapshot),
    provenance: {
      operation: { kind: 'additional_prompt', text: 'after' },
      target: { pipeline: 'build', step: 'review', changeKind: 'additional_prompt' },
      baselineVersions: { config: 'v1', skill: 'hash' },
      evidence: ['fact', 'fact-b'],
      expectedSignal: 'fewer failures',
      generator: {
        id: 'generator',
        model: 'test/model',
        schemaVersion: 1,
        attempt: 1,
        policyRevision: 'policy',
      },
    },
  };
}

function validate(value: Candidate, hypothesis = entity('hypothesis', 3) as Hypothesis): void {
  validateEntity(value, {
    ...state(),
    rev: 5,
    stage: 'generating',
    entities: [entity('problem', 1), hypothesis],
  });
}

describe('candidate snapshots', () => {
  it('rejects provenance-less new candidate events without changing durable state', () => {
    const fixture = generationFixture();
    try {
      const seeded = fixture.seed();
      const before = seeded.current();
      const value = candidate();
      delete value.provenance;
      expect(() => seeded.record(4, { type: 'candidate', entity: value })).toThrow(
        'requires operation provenance',
      );
      expect(seeded.current()).toEqual(before);
      expect(
        fixture.database.prepare('SELECT COUNT(*) AS n FROM improvement_candidates').get(),
      ).toMatchObject({ n: 0 });
    } finally {
      fixture.database.close();
    }
  });
  it('locally builds a canonical data diff and reconstructs the exact result', () => {
    const value = candidate();
    const patch = JSON.parse(value.diff);
    const reconstructed =
      value.baseSnapshot.slice(0, patch.start) +
      patch.insert +
      value.baseSnapshot.slice(patch.start + patch.deleteCount);
    expect(reconstructed).toBe(value.resultSnapshot);
    expect(createHash('sha256').update(reconstructed).digest('hex')).toBe(value.resultDigest);
    expect(() => verifyCandidateSnapshots(value)).not.toThrow();
    expect(() => validate(value)).not.toThrow();
    expect(replayImprovementCandidate(value.baseSnapshot, value.diff)).toBe(value.resultSnapshot);
  });

  it('is deterministic across key order and serialization whitespace', () => {
    const one = buildCandidateSnapshots('{"b":1,"a":2}', '{"a":3,"b":1}');
    expect(one).toEqual(buildCandidateSnapshots('{ "a": 2, "b": 1 }', '{"b":1,"a":3}'));
    expect(one.baseSnapshot).toBe(canonical({ a: 2, b: 1 }));
  });

  it('replays canonical snapshots with numeric-looking step keys byte for byte', () => {
    const base = { variants: [{ steps: { '2': { additionalPrompt: 'old' }, '10': {} } }] };
    const result = structuredClone(base);
    result.variants[0]!.steps['2'].additionalPrompt = 'new';
    const value = buildCandidateSnapshots(JSON.stringify(base), JSON.stringify(result));
    expect(replayImprovementCandidate(value.baseSnapshot, value.diff)).toBe(value.resultSnapshot);
  });

  it('accepts and replays a nondefault variant with numeric step ids and inherited overrides', () => {
    const snapshots = materializeImprovementCandidate({
      tree: parseYaml(
        `swarm:
  specialists:
    reviewer: { name: Reviewer }
  pipelines:
    build:
      steps: [{ id: '2', specialist: reviewer }, { id: '10', specialist: reviewer }]
      variants:
        strict:
          name: Strict
          steps:
            '2': { additional_prompt: before }
            '10': { additional_prompt: unchanged }
`,
        'test',
      ),
      pipeline: 'build',
      variant: 'strict',
      step: '2',
      operation: { kind: 'additional_prompt', text: 'after' },
      skills: [],
      modelAvailable: () => true,
    });
    const value = candidate();
    Object.assign(value, buildCandidateSnapshots(snapshots.baseSnapshot, snapshots.resultSnapshot));
    value.provenance!.target.step = '2';
    const hypothesis = entity('hypothesis', 3) as Hypothesis;
    hypothesis.target = { ...value.provenance!.target };
    expect(() => validate(value, hypothesis)).not.toThrow();
    expect(replayImprovementCandidate(value.baseSnapshot, value.diff)).toBe(value.resultSnapshot);
  });

  it.each(['generated neighbor', 'existing variant', 'extra variant'])(
    'rejects %s tampering with recomputed hashes',
    (scenario) => {
      const value = candidate();
      const result = JSON.parse(value.resultSnapshot);
      const variants = result.pipelines[0].variants;
      if (scenario === 'generated neighbor')
        variants[0].steps.other = { additionalPrompt: 'hidden' };
      if (scenario === 'existing variant') {
        const base = JSON.parse(value.baseSnapshot);
        base.pipelines[0].variants = [
          { id: 'existing', name: null, split: null, skip: [], steps: {} },
        ];
        value.baseSnapshot = JSON.stringify(base);
        variants.unshift({
          id: 'existing',
          name: null,
          split: null,
          skip: [],
          steps: { other: { additionalPrompt: 'hidden' } },
        });
      }
      if (scenario === 'extra variant') variants.push({ ...variants[0], id: 'extra' });
      Object.assign(value, buildCandidateSnapshots(value.baseSnapshot, JSON.stringify(result)));
      expect(() => validate(value)).toThrow();
    },
  );

  it('reproduces Unicode, newlines, deletion and insertions without path interpretation', () => {
    for (const [base, result] of [
      [{ text: '🙂old\nстрока' }, { text: '🙃new\nстрока' }],
      [{ remove: ['a', 'b'], keep: 1 }, { keep: 1 }],
      [{ keep: 1 }, { keep: 1, add: '../../file' }],
    ]) {
      const value = buildCandidateSnapshots(JSON.stringify(base), JSON.stringify(result));
      expect(() => verifyCandidateSnapshots(value)).not.toThrow();
      expect(replayImprovementCandidate(value.baseSnapshot, value.diff)).toBe(value.resultSnapshot);
    }
  });

  it.each(['baseDigest', 'resultDigest', 'baseSnapshot', 'resultSnapshot', 'diff'] as const)(
    'rejects tampered %s both directly and at the entity boundary',
    (field) => {
      const value = candidate();
      value[field] += 'tampered';
      expect(() => verifyCandidateSnapshots(value)).toThrow();
      expect(() => validate(value)).toThrow();
    },
  );

  it('rejects arbitrary patches, alternate encodings and noncanonical snapshots', () => {
    const value = candidate();
    for (const diff of [
      '--- a/swarm.yaml\n+++ b/swarm.yaml',
      JSON.stringify({ ...JSON.parse(value.diff), path: '/project/swarm.yaml' }),
      JSON.stringify(JSON.parse(value.diff), null, 2),
      canonical({ schemaVersion: 1, start: -1, deleteCount: 0, insert: value.resultSnapshot }),
    ])
      expect(() => verifyCandidateSnapshots({ ...value, diff })).toThrow();
    expect(() =>
      verifyCandidateSnapshots({ ...value, baseSnapshot: ` ${value.baseSnapshot}` }),
    ).toThrow();
  });

  it('rejects malformed JSON, non-data snapshots and semantic no-ops', () => {
    for (const base of ['', 'not JSON', 'null', '42', '"string"'])
      expect(() => buildCandidateSnapshots(base, '{}')).toThrow();
    expect(() => buildCandidateSnapshots('{"a":1,"b":2}', '{"b":2,"a":1}')).toThrow('no-op');
  });

  it('rejects malformed persisted splice bounds and extra fields on public replay', () => {
    const value = candidate();
    for (const patch of [
      { ...JSON.parse(value.diff), start: -1 },
      { ...JSON.parse(value.diff), deleteCount: value.baseSnapshot.length + 1 },
      { ...JSON.parse(value.diff), start: 0.5 },
      { ...JSON.parse(value.diff), path: 'swarm.yaml' },
    ])
      expect(() => replayImprovementCandidate(value.baseSnapshot, JSON.stringify(patch))).toThrow();
  });

  it('accepts skill references without inventing a different target', () => {
    const value = candidate();
    value.provenance!.operation = { kind: 'skill_reference', skill: 'review', replaces: 'old' };
    value.provenance!.target.changeKind = 'skill_reference';
    const snapshots = materializeImprovementCandidate({
      tree: parseYaml(
        `swarm:
  specialists:
    reviewer: { name: Reviewer, skills: [old] }
  pipelines:
    build:
      steps: [{ id: review, specialist: reviewer }]
`,
        'test',
      ),
      pipeline: 'build',
      step: 'review',
      operation: value.provenance!.operation,
      skills: ['old', 'review'].map((name) => ({
        name,
        runtime: 'claude',
        path: `/skills/${name}`,
        content: 'Instructions',
        digest: candidateDigest('Instructions'),
      })),
      modelAvailable: () => true,
    });
    Object.assign(value, buildCandidateSnapshots(snapshots.baseSnapshot, snapshots.resultSnapshot));
    const hypothesis = entity('hypothesis', 3) as Hypothesis;
    hypothesis.target = { ...value.provenance!.target };
    expect(() => validate(value, hypothesis)).not.toThrow();
  });

  it.each(['wrong text', 'wrong step', 'unrelated change', 'skill lie'])(
    'rejects valid digests with %s provenance',
    (scenario) => {
      const value = candidate();
      const hypothesis = entity('hypothesis', 3) as Hypothesis;
      if (scenario === 'wrong text')
        value.provenance!.operation = { kind: 'additional_prompt', text: 'not the result' };
      if (scenario === 'wrong step') {
        value.provenance!.target.step = 'other';
        hypothesis.target = { ...value.provenance!.target };
      }
      if (scenario === 'skill lie') {
        value.provenance!.operation = { kind: 'skill_reference', skill: 'review' };
        value.provenance!.target.changeKind = 'skill_reference';
        hypothesis.target = { ...value.provenance!.target };
      }
      if (scenario === 'unrelated change') {
        const result = JSON.parse(value.resultSnapshot);
        result.pipelines[0].steps[1].additionalPrompt = 'hidden change';
        Object.assign(value, buildCandidateSnapshots(value.baseSnapshot, JSON.stringify(result)));
      }
      expect(() => validate(value, hypothesis)).toThrow();
    },
  );

  it('preserves explicit historical rejection references without requiring them on old candidates', () => {
    const value = candidate();
    value.provenance!.previousDecisions = ['decision:old'];
    expect(() => validate(value)).not.toThrow();
    expect(JSON.parse(JSON.stringify(value)).provenance.previousDecisions).toEqual([
      'decision:old',
    ]);
    value.provenance!.previousDecisions = ['decision:old', 'decision:old'];
    expect(() => validate(value)).toThrow('previous decisions');
    value.provenance!.previousDecisions = [''];
    expect(() => validate(value)).toThrow('previous decisions');
  });

  it.each([
    ['evidence', ['other', 'fact-b']],
    ['expectedSignal', 'untrusted prediction'],
    ['baselineVersions', { config: 'v2' }],
    ['target', { pipeline: 'build', step: 'other', changeKind: 'additional_prompt' }],
    ['operation', { kind: 'additional_prompt', text: 'after', path: 'swarm.yaml' }],
    ['operation', { kind: 'skill_reference', skill: 'review' }],
    [
      'generator',
      {
        id: 'generator',
        model: 'test/model',
        schemaVersion: 2,
        attempt: 1,
        policyRevision: 'policy',
      },
    ],
    [
      'generator',
      {
        id: 'generator',
        model: 'test/model',
        schemaVersion: 1,
        attempt: 0,
        policyRevision: 'policy',
      },
    ],
    [
      'generator',
      {
        id: 'generator',
        model: 'test/model',
        schemaVersion: 1,
        attempt: 1,
        policyRevision: 'changed',
      },
    ],
  ])('rejects invalid provenance %s', (field, replacement) => {
    const value = candidate();
    Object.assign(value.provenance!, { [field as string]: replacement });
    expect(() => validate(value)).toThrow();
  });

  it('reads a legacy serialized record without adding or requiring provenance', () => {
    const legacy = JSON.parse(JSON.stringify(entity('candidate', 5))) as Candidate;
    expect(() => validate(legacy)).not.toThrow();
    expect(legacy).not.toHaveProperty('provenance');
    expect(JSON.parse(JSON.stringify(legacy))).not.toHaveProperty('provenance');
    expect(
      improvementEntitySchema.parse({ ...legacy, baseSnapshot: '', resultSnapshot: '', diff: '' }),
    ).not.toHaveProperty('provenance');
  });

  it('preserves new provenance through the strict IPC contract', () => {
    const value = candidate();
    value.provenance!.previousDecisions = ['decision:old'];
    const wire = { ...value, baseSnapshot: '', resultSnapshot: '', diff: '' };
    expect(improvementEntitySchema.parse(wire)).toEqual(wire);
    expect(
      improvementEntitySchema.safeParse({
        ...wire,
        provenance: { ...value.provenance, generatedPatch: 'untrusted' },
      }).success,
    ).toBe(false);
  });
});
