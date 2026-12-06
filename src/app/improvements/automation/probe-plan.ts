import type { ImprovementProbePlanPort } from '../../../feature/improvements/ports/index.ts';
import { verifyCandidateSnapshots } from '../../../feature/improvements/services/index.ts';
import type {
  Candidate,
  ImprovementState,
  ProbePlanSnapshot,
} from '../../../feature/improvements/types/index.ts';
import type { RunsServices } from '../../../feature/runs/services/index.ts';
import {
  probeRootOf,
  sourceSkip,
  type Group,
  type Run,
  type RunState,
} from '../../../feature/runs/types/index.ts';
import { findPipeline, type ResolvedConfig } from '../../../feature/swarm-config/types/index.ts';
import type { readGenerationSource } from '../generation-source.ts';

/** Side identities are independent of the user's variant names (including `improved`). */
const BASELINE_VARIANT = 'baseline';
const IMPROVED_VARIANT = 'improved';

function parseSnapshot(text: string): ResolvedConfig {
  return JSON.parse(text) as ResolvedConfig;
}

/**
 * The run whose task the probes repeat: the candidate's first validated evidence entry, at its
 * root. Evidence cites facts (`runs/<id>/groups/…/attempts/…/rejected`), so an entry names its
 * run by its `runs/<id>/` prefix; a bare run id resolves directly.
 */
function sourceOf(
  runs: Pick<RunsServices, 'states'>,
  state: ImprovementState,
  candidate: Candidate,
): { source: RunState; evidenceGroup: string | null } | { reason: string } {
  const text = (entry: unknown): entry is string =>
    typeof entry === 'string' && entry.trim() !== '';
  const evidence = (candidate.provenance?.evidence ?? []).filter(text);
  const ids = evidence.length > 0 ? evidence : candidate.sourceRootIds.filter(text);
  if (ids.length === 0) return { reason: 'candidate_evidence_missing' };
  const resolve = (id: string): string | null => {
    if (runs.states.lookup(id) !== undefined) return id;
    const [head, runId] = id.split('/');
    return head === 'runs' && runId !== undefined && runs.states.lookup(runId) !== undefined
      ? runId
      : null;
  };
  for (const id of ids) {
    const named = resolve(id);
    if (named === null) return { reason: `candidate_root_gone:${id}` };
    const rootId = probeRootOf((run) => {
      const found = runs.states.lookup(run)?.run;
      return found ? { probeOf: found.probeOf } : undefined;
    }, named);
    const source = runs.states.lookup(rootId);
    if (source === undefined) return { reason: `candidate_root_gone:${rootId}` };
    if (source.run.repository !== state.repository || source.run.pipeline !== state.pipeline) {
      return { reason: 'candidate_scope_mismatch' };
    }
    const match = /^runs\/[^/]+\/groups\/([^/]+)\//.exec(id);
    return { source: structuredClone(source), evidenceGroup: match?.[1] ?? null };
  }
  return { reason: `candidate_root_gone:${ids[0]!}` };
}

/** The group of the source run whose input the probes repeat: the split step, else the first task. */
function groupOf(
  source: RunState,
  evidenceGroup: string | null,
): { group: Group } | { reason: string } {
  if (evidenceGroup !== null) {
    const found = [...(source.split === null ? [] : [source.split]), ...source.groups].find(
      (entry) => entry.slug === evidenceGroup,
    );
    return found
      ? { group: found }
      : { reason: `candidate_group_gone:${source.run.id}/${evidenceGroup}` };
  }
  const split = source.split;
  if (split !== null) return { group: split };
  const [first] = source.groups;
  if (!first) return { reason: `candidate_root_unprobeable:${source.run.id}` };
  return { group: first };
}

function launchIdentity(source: RunState, group: Group, config: ResolvedConfig): string {
  return JSON.stringify([
    source.run.id,
    source.run.repository,
    source.run.pipeline,
    source.run.baseCommit,
    source.run.provider,
    source.run.number,
    sourceSkip(config, source),
    source.run.attachments,
    group.slug,
    group.task,
    group.title,
    source.split?.slug === group.slug,
  ]);
}

async function pinAttachments(
  run: Run,
  read?: (run: Run, id: string) => Promise<Uint8Array>,
): Promise<{ reason: string } | { digests: Record<string, string> }> {
  if (run.attachments.length > 0 && read === undefined)
    return { reason: 'candidate_attachments_unverified' };
  const digests: Record<string, string> = {};
  for (const attachment of run.attachments) {
    const bytes = await read!(run, attachment.id);
    if (bytes.byteLength !== attachment.size) return { reason: 'candidate_attachment_size' };
    digests[attachment.id] = createHash('sha256').update(bytes).digest('hex');
  }
  return { digests };
}

function sourceChanged(
  runs: Pick<RunsServices, 'states'>,
  state: ImprovementState,
  candidate: Candidate,
  source: RunState,
  group: Group,
  base: ResolvedConfig,
): string | null {
  const latest = sourceOf(runs, state, candidate);
  if ('reason' in latest) return latest.reason;
  const latestGroup = groupOf(latest.source, latest.evidenceGroup);
  if ('reason' in latestGroup) return latestGroup.reason;
  return launchIdentity(source, group, base) ===
    launchIdentity(latest.source, latestGroup.group, base)
    ? null
    : 'candidate_probe_input_changed';
}

/**
 * Pins one immutable plan for the published candidate: the source run of its own evidence, the
 * base commit and task it ran, and the two verified snapshot configurations. The digests are
 * rechecked here; a lost or tampered snapshot is a refusal with a reason, never a substitute input.
 */
export function improvementProbePlan(
  runs: Pick<RunsServices, 'states'>,
  readSource?: (repository: string) => ReturnType<typeof readGenerationSource>,
  readAttachment?: (run: Run, id: string) => Promise<Uint8Array>,
): ImprovementProbePlanPort {
  const port: ImprovementProbePlanPort = {
    async prepare({ state, candidate, repetitions }) {
      try {
        verifyCandidateSnapshots(candidate);
        const resolved = sourceOf(runs, state, candidate);
        if ('reason' in resolved) return { reason: resolved.reason };
        const { source, evidenceGroup } = resolved;
        const selected = groupOf(source, evidenceGroup);
        if ('reason' in selected) return { reason: selected.reason };
        const { group } = selected;
        const base = parseSnapshot(candidate.baseSnapshot);
        const result = parseSnapshot(candidate.resultSnapshot);
        if (findPipeline(base, state.pipeline) === undefined) return { reason: 'pipeline_missing' };
        if (findPipeline(result, state.pipeline) === undefined)
          return { reason: 'candidate_pipeline_missing' };
        const current = readSource?.(state.repository);
        const manifest = candidate.sourceVersions['skills:manifest'];
        if (manifest !== undefined && current?.sourceVersions['skills:manifest'] !== manifest)
          return { reason: 'candidate_skills_changed' };
        const attachments = await pinAttachments(source.run, readAttachment);
        if ('reason' in attachments) return attachments;
        // Remote attachment reads yield. Recheck the source and catalog after the last await,
        // rather than admitting a source that changed during the reads.
        const changed = sourceChanged(runs, state, candidate, source, group, base);
        if (changed !== null) return { reason: changed };
        if (
          readSource?.(state.repository).sourceVersions['skills:manifest'] !==
          current?.sourceVersions['skills:manifest']
        )
          return { reason: 'candidate_skills_changed' };
        const plan: ProbePlanSnapshot = {
          rootRunId: source.run.id,
          sourceGroup: group.slug,
          task: group.task,
          baseCommit: source.run.baseCommit,
          input: {
            groupTitle: group.title,
            split: source.split?.slug === group.slug,
            provider: source.run.provider,
            skip: sourceSkip(base, source),
            attachments: structuredClone(source.run.attachments),
            attachmentDigests: attachments.digests,
            number: source.run.number,
            skills: (current?.skills ?? []).map(({ path, digest, name, runtime }) => ({
              path,
              digest,
              name,
              runtime,
            })),
          },
          repetitions,
          baseline: {
            variant: BASELINE_VARIANT,
            config: candidate.baseSnapshot,
            digest: candidate.baseDigest,
          },
          candidate: {
            variant: IMPROVED_VARIANT,
            config: candidate.resultSnapshot,
            digest: candidate.resultDigest,
          },
        };
        return plan;
      } catch (error) {
        return { reason: `candidate_snapshots_invalid:${(error as Error).message}` };
      }
    },
    async verify({ state, candidate, plan }) {
      const current = await port.prepare({ state, candidate, repetitions: plan.repetitions });
      if ('reason' in current) return current;
      return JSON.stringify(current) === JSON.stringify(plan)
        ? null
        : { reason: 'candidate_probe_input_changed' };
    },
  };
  return port;
}
import { createHash } from 'node:crypto';
