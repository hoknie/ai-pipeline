import type { AgentsService } from '../../../feature/agents/services/index.ts';
import type { ImprovementDecisionEditorPort } from '../../../feature/improvements/ports/index.ts';
import type {
  ActiveImprovementOverlay,
  DecisionEdit,
} from '../../../feature/improvements/types/index.ts';
import { projectImprovementApproval } from '../../../feature/swarm-edit/services/index.ts';
import {
  candidateDigest,
  candidateSnapshot,
  loadImprovementBaseline,
  resolveImprovementTree,
  type ConfigService,
} from '../../../feature/swarm-config/services/index.ts';
import { conflict } from '../../../platform/errors/index.ts';
import { decisionEditorError } from './editor-errors.ts';
import { applyVariant, findPipeline } from '../../../feature/swarm-config/types/index.ts';
import {
  readGenerationSkills,
  readGenerationSource,
  prepareGenerationModels,
} from '../generation-source.ts';

type Dependencies = { config: ConfigService; agents: AgentsService };
const physical = (versions: Record<string, string>) =>
  Object.fromEntries(Object.entries(versions).filter(([key]) => !key.startsWith('managed:')));

function currentPhysical(deps: Dependencies, repository: string) {
  const source = loadImprovementBaseline(deps.config.pathsOf(repository));
  const skills = readGenerationSkills(deps, repository);
  return {
    ...source.sourceVersions,
    'skills:manifest': candidateDigest(candidateSnapshot(skills)),
  };
}

/** All external sources must still match, including inherited files and local skill bytes. */
function verifySources(
  deps: Dependencies,
  edit: DecisionEdit,
  versions: Record<string, string> = currentPhysical(deps, edit.repository),
) {
  if (candidateSnapshot(versions) !== candidateSnapshot(physical(edit.sourceVersions)))
    throw conflict(
      'improvements.source_stale',
      'Configuration sources changed; your edits were preserved',
    );
  const after = JSON.parse(edit.afterSnapshot);
  const checked = resolveImprovementTree(after.tree, after.config);
  // Clone origin is inherited from the tested specialist, not a new file origin.
  for (const specialist of checked.specialists) {
    const saved = after.config.specialists.find(
      (entry: { slug: string }) => entry.slug === specialist.slug,
    );
    if (saved) specialist.level = saved.level;
  }
  if (candidateSnapshot(checked) !== candidateSnapshot(after.config))
    throw conflict('improvements.projection_invalid', 'Managed configuration is invalid');
}

export function decisionEditor(deps: Dependencies): ImprovementDecisionEditorPort {
  return {
    async preview(binding) {
      try {
        const candidate = binding.candidate;
        const source = readGenerationSource(deps, binding.repository);
        const version = candidateDigest(candidateSnapshot(source.sourceVersions));
        if (candidate.provenance?.baselineVersions.harness !== version)
          throw conflict('improvements.source_stale', 'Candidate source version is stale');
        // Experiment arm names ("baseline"/"candidate") are not source variant ids.
        // Recover the unique source projection from both immutable tested snapshots.
        const variants = [
          'default',
          ...(findPipeline(source.config, binding.pipeline)?.variants ?? [])
            .filter((entry) => !entry.skip.length)
            .map((entry) => entry.id),
        ];
        const modelAvailable = await prepareGenerationModels(deps, binding.repository);
        const matches = variants
          .filter(
            (variant) =>
              candidateSnapshot(applyVariant(source.config, binding.pipeline, variant)) ===
              candidate.baseSnapshot,
          )
          .map((variant) =>
            projectImprovementApproval({
              ...source,
              pipeline: binding.pipeline,
              step: candidate.provenance!.target.step,
              variant,
              operation: candidate.provenance!.operation,
              modelAvailable,
            }),
          )
          .filter((entry) => entry.resultSnapshot === candidate.resultSnapshot);
        if (matches.length !== 1)
          throw conflict(
            'improvements.projection_invalid',
            'Approved operation does not reproduce the tested snapshots',
          );
        const projected = matches[0]!;
        const beforeSnapshot = candidateSnapshot({ tree: source.tree, config: source.config });
        const afterSnapshot = candidateSnapshot({ tree: projected.tree, config: projected.config });
        return {
          repository: binding.repository,
          pipeline: binding.pipeline,
          step: candidate.provenance.target.step,
          sourceKind: 'managed',
          file: `managed:improvements/${binding.pipeline}/${candidate.provenance.target.step}`,
          before: candidateDigest(beforeSnapshot),
          after: candidateDigest(afterSnapshot),
          beforeSnapshot,
          afterSnapshot,
          sourceVersions: source.sourceVersions,
          operation: candidate.provenance.operation,
          diff: approvalDiff(source.tree, projected.tree),
        };
      } catch (error) {
        decisionEditorError(error);
      }
    },
    verify(edit) {
      try {
        verifySources(deps, edit);
      } catch (error) {
        decisionEditorError(error);
      }
    },
  };
}

/** Exact changed paths in the managed tree, not a replacement of the user's YAML. */
function approvalDiff(before: unknown, after: unknown, path = ''): string {
  if (candidateSnapshot(before) === candidateSnapshot(after)) return '';
  if (before && after && typeof before === 'object' && typeof after === 'object') {
    const a = before as Record<string, unknown>,
      b = after as Record<string, unknown>;
    return [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .sort()
      .map((key) =>
        approvalDiff(a[key], b[key], `${path}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`),
      )
      .filter(Boolean)
      .join('\n');
  }
  return `@@ ${path} @@\n- ${JSON.stringify(before) ?? '(absent)'}\n+ ${JSON.stringify(after) ?? '(absent)'}`;
}

/** Installed before lifecycle recovery: committed SQLite state is immediately the active version. */
export function installDecisionOverlays(
  deps: Dependencies,
  active: (repository: string) => ActiveImprovementOverlay[],
) {
  deps.config.approvedConfiguration = (repository, source, skills) => {
    let overlays = active(repository);
    if (!overlays.length) return source;
    // Drift retires materialization, not the durable decision. Explicit rollback
    // still verifies the original sources and refuses to overwrite user edits.
    let physicalVersions: Record<string, string>;
    try {
      physicalVersions = {
        ...source.sourceVersions,
        'skills:manifest': candidateDigest(
          candidateSnapshot(skills ?? readGenerationSkills(deps, repository)),
        ),
      };
    } catch {
      // An unverifiable skill catalog disables managed materialization, not valid
      // physical configuration. Publication and rollback still use strict verify.
      return source;
    }
    const versions = candidateSnapshot(physicalVersions);
    overlays = overlays.filter(
      (entry) => candidateSnapshot(physical(entry.sourceVersions)) === versions,
    );
    if (!overlays.length) return source;
    const tips = overlays.filter(
      (entry) =>
        !overlays.some(
          (other) => other.sourceVersions[`managed:${entry.decisionId}`] !== undefined,
        ),
    );
    if (tips.length !== 1)
      throw conflict('improvements.overlay_conflict', 'Managed version ancestry requires recovery');
    const overlay = tips[0]!;
    for (const entry of overlays) verifySources(deps, entry, physicalVersions);
    const saved = JSON.parse(overlay.afterSnapshot);
    return {
      tree: saved.tree,
      config: saved.config,
      sourceVersions: {
        ...source.sourceVersions,
        ...Object.fromEntries(
          overlays.map((entry) => [`managed:${entry.decisionId}`, entry.after]),
        ),
      },
    };
  };
}
