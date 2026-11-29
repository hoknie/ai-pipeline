import { createHash } from 'node:crypto';
import { invalid } from '../../../../platform/errors/index.ts';
import { canonical } from '../../types/canonical.ts';
import type { Candidate, Hypothesis } from '../../types/entities.ts';
import { stepSpecialist, type ResolvedConfig } from '../../../swarm-config/types/index.ts';
import { verifyCandidateVariant } from './variant.ts';

function requireValue(condition: unknown, message: string): asserts condition {
  if (!condition) throw invalid('improvements.candidate', message);
}

function snapshot(value: string): string {
  try {
    const parsed: unknown = JSON.parse(value);
    requireValue(parsed !== null && typeof parsed === 'object', 'Candidate snapshot must be data');
    return canonical(parsed);
  } catch {
    throw invalid('improvements.candidate', 'Candidate snapshot must be valid JSON data');
  }
}

function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** A data-only splice over canonical serialized snapshots, never a model-supplied file patch. */
function diff(base: string, result: string): string {
  let start = 0;
  while (start < base.length && start < result.length && base[start] === result[start]) start++;
  let end = 0;
  while (
    end < base.length - start &&
    end < result.length - start &&
    base[base.length - end - 1] === result[result.length - end - 1]
  )
    end++;
  return canonical({
    schemaVersion: 1,
    start,
    deleteCount: base.length - start - end,
    insert: result.slice(start, result.length - end),
  });
}

export function buildCandidateSnapshots(baseSnapshot: string, resultSnapshot: string) {
  const base = snapshot(baseSnapshot);
  const result = snapshot(resultSnapshot);
  requireValue(base !== result, 'Candidate snapshot change must not be a no-op');
  const snapshots = {
    baseSnapshot: base,
    resultSnapshot: result,
    baseDigest: digest(base),
    resultDigest: digest(result),
    diff: diff(base, result),
  };
  verifyCandidateSnapshots(snapshots);
  return snapshots;
}

export function verifyCandidateSnapshots(
  candidate: Pick<
    Candidate,
    'baseSnapshot' | 'resultSnapshot' | 'baseDigest' | 'resultDigest' | 'diff'
  >,
): void {
  const { baseSnapshot: base, resultSnapshot: result } = candidate;
  requireValue(
    snapshot(base) === base && snapshot(result) === result && base !== result,
    'Candidate snapshots must be canonical and different',
  );
  requireValue(
    digest(base) === candidate.baseDigest && digest(result) === candidate.resultDigest,
    'Candidate snapshot digest mismatch',
  );
  // Compare with the locally rebuilt encoding before parsing: rejects extra fields, alternate
  // encodings, out-of-range offsets and arbitrary generated patches without interpreting them.
  requireValue(candidate.diff === diff(base, result), 'Candidate diff is not the exact local diff');
  const splice = JSON.parse(candidate.diff) as {
    start: number;
    deleteCount: number;
    insert: string;
  };
  requireValue(
    base.slice(0, splice.start) + splice.insert + base.slice(splice.start + splice.deleteCount) ===
      result,
    'Candidate diff does not reproduce the result',
  );
}

const text = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

function keys(value: object, allowed: string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

/** Provenance describes an executable change, not merely an unrelated JSON splice. */
function verifyOperation(candidate: Candidate): void {
  const { target, operation } = candidate.provenance!;
  const base = JSON.parse(candidate.baseSnapshot) as ResolvedConfig;
  const result = JSON.parse(candidate.resultSnapshot) as ResolvedConfig;
  requireValue(
    Array.isArray(base.pipelines) &&
      Array.isArray(result.pipelines) &&
      Array.isArray(base.specialists) &&
      Array.isArray(result.specialists),
    'Candidate operation requires executable configuration snapshots',
  );
  const before = base.pipelines.find((p) => p.id === target.pipeline);
  const after = result.pipelines.find((p) => p.id === target.pipeline);
  const step = before?.steps.find((s) => s.id === target.step);
  const changed = after?.steps.find((s) => s.id === target.step);
  requireValue(before && after && step && changed, 'Candidate operation target is missing');
  const specialist = stepSpecialist(base, step);
  const replacement = stepSpecialist(result, changed);
  requireValue(specialist && replacement, 'Candidate operation specialist is missing');
  const expectedStep = { ...step };
  const expectedSpecialist = { ...specialist };
  if (operation.kind === 'additional_prompt') {
    expectedStep.additionalPrompt = step.additionalPrompt
      ? `${step.additionalPrompt}\n\n${operation.text}`
      : operation.text;
  } else {
    const skills = [...specialist.skills];
    requireValue(!skills.includes(operation.skill), 'Candidate operation is a duplicate skill');
    if (operation.replaces === undefined) skills.push(operation.skill);
    else {
      const index = skills.indexOf(operation.replaces);
      requireValue(index >= 0, 'Candidate operation replacement skill is missing');
      skills[index] = operation.skill;
    }
    expectedSpecialist.skills = skills;
    expectedSpecialist.slug = replacement.slug;
    expectedStep.specialist = replacement.slug;
  }
  requireValue(
    canonical(expectedStep) === canonical(changed) &&
      canonical(expectedSpecialist) === canonical(replacement),
    'Candidate operation does not match the actual target change',
  );
  verifyCandidateVariant(base, result, candidate.provenance!, expectedStep);
  // Generated variants and a target-local specialist clone are representation metadata;
  // the remainder of the executable configuration must stay identical.
  const normalized = structuredClone(result);
  const pipeline = normalized.pipelines.find((p) => p.id === target.pipeline)!;
  pipeline.steps = pipeline.steps.map((s) => (s.id === target.step ? step : s));
  pipeline.variants = before.variants;
  normalized.specialists = normalized.specialists.filter(
    (s) => s.slug !== replacement.slug || base.specialists.some((old) => old.slug === s.slug),
  );
  requireValue(
    canonical(normalized) === canonical(base),
    'Candidate changes outside its operation',
  );
}

export function validateCandidateProvenance(candidate: Candidate, hypothesis: Hypothesis): void {
  const source = candidate.provenance;
  if (source === undefined) return;
  requireValue(
    source !== null &&
      typeof source === 'object' &&
      keys(source, [
        'operation',
        'target',
        'baselineVersions',
        'evidence',
        'expectedSignal',
        'previousDecisions',
        'generator',
      ]),
    'Invalid candidate provenance',
  );
  requireValue(
    hypothesis.target &&
      canonical(source.target) === canonical(hypothesis.target) &&
      source.target.pipeline === candidate.pipeline &&
      text(source.target.step) &&
      source.expectedSignal === hypothesis.expectedSignal &&
      text(source.expectedSignal) &&
      Array.isArray(source.evidence) &&
      source.evidence.length >= 2 &&
      new Set(source.evidence).size === source.evidence.length &&
      source.evidence.every(text) &&
      canonical(source.evidence) === canonical(hypothesis.sourceIds),
    'Candidate must preserve hypothesis target, evidence and expected signal',
  );
  requireValue(
    source.baselineVersions !== null &&
      typeof source.baselineVersions === 'object' &&
      !Array.isArray(source.baselineVersions) &&
      Object.keys(source.baselineVersions).length > 0 &&
      Object.entries(source.baselineVersions).every(([key, value]) => text(key) && text(value)) &&
      Object.entries(candidate.sourceVersions).every(
        ([key, value]) => source.baselineVersions[key] === value,
      ),
    'Candidate baseline versions must preserve source versions',
  );
  const operation = source.operation;
  requireValue(
    operation &&
      operation.kind === source.target.changeKind &&
      (operation.kind === 'additional_prompt'
        ? keys(operation, ['kind', 'text']) && text(operation.text)
        : operation.kind === 'skill_reference' &&
          keys(operation, ['kind', 'skill', 'replaces']) &&
          text(operation.skill) &&
          (operation.replaces === undefined ||
            (text(operation.replaces) && operation.replaces !== operation.skill))),
    'Candidate operation must match its target',
  );
  const generator = source.generator;
  requireValue(
    source.previousDecisions === undefined ||
      (Array.isArray(source.previousDecisions) &&
        source.previousDecisions.every(text) &&
        new Set(source.previousDecisions).size === source.previousDecisions.length),
    'Candidate previous decisions must be unique nonempty IDs',
  );
  requireValue(
    generator &&
      keys(generator, ['id', 'model', 'schemaVersion', 'attempt', 'policyRevision']) &&
      text(generator.id) &&
      text(generator.model) &&
      generator.schemaVersion === 1 &&
      Number.isSafeInteger(generator.attempt) &&
      generator.attempt > 0 &&
      generator.policyRevision === candidate.policyRevision,
    'Candidate generator model, schema, attempt and policy required',
  );
  verifyCandidateSnapshots(candidate);
  verifyOperation(candidate);
}
