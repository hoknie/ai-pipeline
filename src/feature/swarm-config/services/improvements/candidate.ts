import { rejected } from '../../../../platform/errors/index.ts';
import {
  applyVariant,
  checkVariant,
  findPipeline,
  stepSpecialist,
  type ResolvedConfig,
  type Specialist,
  ConfigLoadError,
} from '../../types/index.ts';
import type {
  ImprovementCandidateInput,
  MaterializedImprovementCandidate,
} from '../../types/improvements/candidate.ts';
import { validateConfig } from '../validate.ts';
import {
  candidateDigest,
  candidateSnapshot,
  checkCandidateSkill,
  checkCandidateText,
  checkSafetyRemoval,
} from './candidate-safety.ts';

type Mapping = Record<string, any>;

function validated(tree: unknown): ResolvedConfig {
  const result = validateConfig(tree);
  if (!result.ok)
    throw rejected(
      `invalid candidate configuration: ${result.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`,
    );
  return result.config;
}

function withOrigins(config: ResolvedConfig, source: ResolvedConfig): ResolvedConfig {
  const sections = ['specialists', 'chains', 'providers', 'roles', 'actions'] as const;
  const result = { ...config, defaultProvider: source.defaultProvider };
  for (const section of sections) {
    const levels = new Map(
      source[section].map((entry) => ['slug' in entry ? entry.slug : entry.id, entry.level]),
    );
    Object.assign(result, {
      [section]: config[section].map((entry) => ({
        ...entry,
        level: levels.get('slug' in entry ? entry.slug : entry.id) ?? entry.level,
      })),
    });
  }
  return result;
}

/** Validate a managed projection with the same origin metadata as its source. */
export function resolveImprovementTree(tree: unknown, source: ResolvedConfig): ResolvedConfig {
  const result = validateConfig(tree);
  if (!result.ok) throw new ConfigLoadError({ kind: 'invalid', errors: result.errors });
  return withOrigins(result.config, source);
}

function skillList(input: ImprovementCandidateInput, specialist: Specialist): string[] {
  const operation = input.operation;
  if (operation.kind !== 'skill_reference') return specialist.skills;
  const skills = [...specialist.skills];
  if (skills.includes(operation.skill))
    throw rejected('candidate skill is a duplicate or no-op', 'improvements.candidate.noop');
  if (operation.replaces !== undefined) {
    const index = skills.indexOf(operation.replaces);
    if (index < 0)
      throw rejected(
        'candidate replacement skill is not in the baseline',
        'improvements.candidate.skill_unavailable',
      );
    const removed = input.skills.find(
      (s) => s.name === operation.replaces && s.runtime === specialist.runtime,
    );
    if (!removed)
      throw rejected(
        'candidate replacement skill is unavailable',
        'improvements.candidate.skill_unavailable',
      );
    const replacement = input.skills.find(
      (s) => s.name === operation.skill && s.runtime === specialist.runtime,
    );
    checkSafetyRemoval(removed.content, replacement?.content ?? '');
    skills[index] = operation.skill;
  } else skills.push(operation.skill);
  return skills;
}

function checkDependencies(input: ImprovementCandidateInput, config: ResolvedConfig): void {
  const pipeline = findPipeline(config, input.pipeline)!;
  const executors = [
    ...pipeline.steps,
    ...(pipeline.split ? [{ ...pipeline.split, id: 'split' }] : []),
  ];
  for (const step of executors) {
    const specialist = stepSpecialist(config, step);
    if (!specialist || !input.modelAvailable(specialist, config))
      throw rejected(
        `execution model unavailable for step: ${step.id}`,
        'improvements.candidate.model_unavailable',
      );
    for (const name of specialist.skills) {
      const matches = input.skills.filter(
        (s) => s.name === name && s.runtime === specialist.runtime,
      );
      if (matches.length > 1) throw rejected(`ambiguous local skill reference: ${name}`);
      const skill = matches[0];
      if (!skill)
        throw rejected(
          `local skill unavailable: ${name}`,
          'improvements.candidate.skill_unavailable',
        );
      checkCandidateSkill(skill);
    }
  }
}

function checkSafeguards(
  base: ResolvedConfig,
  result: ResolvedConfig,
  input: ImprovementCandidateInput,
): void {
  const before = findPipeline(base, input.pipeline)!;
  const after = findPipeline(result, input.pipeline)!;
  for (const [index, step] of before.steps.entries()) {
    const changed = after.steps[index]!;
    const a = stepSpecialist(base, step)!;
    const b = stepSpecialist(result, changed)!;
    const { slug: _a, skills: _as, ...aGuard } = a;
    const { slug: _b, skills: _bs, ...bGuard } = b;
    const { specialist: _s, additionalPrompt: _p, ...stepGuard } = step;
    const { specialist: _cs, additionalPrompt: _cp, ...changedGuard } = changed;
    if (
      candidateSnapshot(aGuard) !== candidateSnapshot(bGuard) ||
      candidateSnapshot(stepGuard) !== candidateSnapshot(changedGuard)
    )
      throw rejected(
        'candidate changes effective execution safeguards',
        'improvements.candidate.safeguards',
      );
  }
}

/** Only this trusted adapter edits the copied tree; model output never becomes a YAML patch. */
export function materializeImprovementCandidate(
  input: ImprovementCandidateInput,
): MaterializedImprovementCandidate {
  const checked = validated(input.tree);
  if (
    input.config &&
    candidateSnapshot(withOrigins(checked, input.config)) !== candidateSnapshot(input.config)
  )
    throw rejected('candidate baseline metadata does not match the captured source');
  const original = input.config ?? checked;
  const selected = input.variant ?? 'default';
  const problem = checkVariant(original, input.pipeline, selected);
  if (problem) throw rejected(problem);
  const base = applyVariant(original, input.pipeline, selected);
  const pipeline = findPipeline(base, input.pipeline);
  if (!pipeline || pipeline.split?.pipeline)
    throw rejected('candidate requires a local step pipeline');
  const step = pipeline.steps.find((s) => s.id === input.step);
  if (!step) throw rejected(`unknown candidate step: ${input.step}`);
  const selectedVariant = pipeline.variants?.find((v) => v.id === selected);
  if (selectedVariant?.skip.length)
    throw rejected('candidate baseline must not skip required steps');
  const specialist = stepSpecialist(base, step)!;
  const tree = structuredClone(input.tree) as Mapping;
  const raw = tree.swarm.pipelines[input.pipeline] as Mapping;
  const identity = candidateDigest(
    candidateSnapshot([input.pipeline, input.step, selected, input.operation]),
  ).slice(0, 20);
  const variant = `candidate-${identity}`;
  const overrides = structuredClone(selected === 'default' ? {} : raw.variants[selected]);
  if (raw.variants?.[variant]) throw rejected(`candidate variant collision: ${variant}`);
  overrides.steps ??= {};
  overrides.steps[input.step] ??= {};
  applyOperation(
    input,
    tree,
    overrides.steps[input.step],
    specialist,
    step.additionalPrompt,
    identity,
  );
  raw.variants ??= {};
  raw.variants[variant] = overrides;
  const result = applyVariant(withOrigins(validated(tree), original), input.pipeline, variant);
  const target = findPipeline(result, input.pipeline)!.steps.find((s) => s.id === input.step)!;
  const clone = result.specialists.find((s) => s.slug === target.specialist);
  if (input.operation.kind === 'skill_reference' && clone) clone.level = specialist.level;
  checkDependencies(input, base);
  checkDependencies(input, result);
  checkSafeguards(base, result, input);
  const baseSnapshot = candidateSnapshot(base);
  const resultSnapshot = candidateSnapshot(result);
  const baseDigest = candidateDigest(baseSnapshot);
  const resultDigest = candidateDigest(resultSnapshot);
  const diff = candidateSnapshot({ baseDigest, result: JSON.parse(resultSnapshot) });
  if (replayImprovementCandidate(baseSnapshot, diff) !== resultSnapshot)
    throw rejected('candidate diff does not reproduce the result');
  return { tree, baseSnapshot, resultSnapshot, baseDigest, resultDigest, diff, variant };
}

function applyOperation(
  input: ImprovementCandidateInput,
  tree: Mapping,
  override: Mapping,
  specialist: Specialist,
  prompt: string | null,
  identity: string,
): void {
  const operation = input.operation;
  const keys = Object.keys(operation).sort().join(',');
  if (operation.kind === 'additional_prompt') {
    if (keys !== 'kind,text' || typeof operation.text !== 'string' || !operation.text.trim())
      throw rejected('candidate requires one nonempty additional_prompt operation');
    if (operation.text === prompt)
      throw rejected('candidate additional_prompt is a no-op', 'improvements.candidate.noop');
    checkCandidateText(operation.text);
    override.additional_prompt = prompt ? `${prompt}\n\n${operation.text}` : operation.text;
  } else if (operation.kind === 'skill_reference') {
    if (
      !['kind,skill', 'kind,replaces,skill'].includes(keys) ||
      typeof operation.skill !== 'string' ||
      !operation.skill.trim()
    )
      throw rejected('candidate requires one skill_reference operation');
    const clone = `candidate-${identity}`;
    if (tree.swarm.specialists[clone]) throw rejected(`candidate specialist collision: ${clone}`);
    tree.swarm.specialists[clone] = {
      ...structuredClone(tree.swarm.specialists[specialist.slug]),
      skills: skillList(input, specialist),
    };
    override.specialist = clone;
  } else throw rejected('unsupported candidate operation');
}

export function replayImprovementCandidate(baseSnapshot: string, diff: string): string {
  const patch = JSON.parse(diff);
  if (patch?.schemaVersion === 1) {
    if (
      Object.keys(patch).sort().join(',') !== 'deleteCount,insert,schemaVersion,start' ||
      !Number.isSafeInteger(patch.start) ||
      !Number.isSafeInteger(patch.deleteCount) ||
      patch.start < 0 ||
      patch.deleteCount < 0 ||
      patch.start + patch.deleteCount > baseSnapshot.length ||
      typeof patch.insert !== 'string'
    )
      throw rejected('invalid candidate splice diff');
    const result =
      baseSnapshot.slice(0, patch.start) +
      patch.insert +
      baseSnapshot.slice(patch.start + patch.deleteCount);
    if (candidateSnapshot(JSON.parse(result)) !== result)
      throw rejected('candidate splice result is not canonical');
    return result;
  }
  if (patch.baseDigest !== candidateDigest(baseSnapshot))
    throw rejected('candidate base digest mismatch');
  return candidateSnapshot(patch.result);
}
