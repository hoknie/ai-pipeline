import { createHash } from 'node:crypto';
import type { ImprovementPolicy } from '../../swarm-config/types/index.ts';
import type { AnalysisResponse, HypothesisTarget, Problem } from '../types/entities.ts';
import type { DetectionClaim, DetectionPolicy, TerminalFact } from '../types/detection.ts';
import type { ImprovementCommand, ImprovementEvent } from '../types/index.ts';
import type { AnalysisService } from './analysis.ts';
import type { DetectionService } from './detection.ts';
import type { ImprovementStateService } from './state.ts';
import { analysisSourceChanged, type ValidationContext } from './analysis-guards.ts';
import { citedRoots, hypothesisProblem, markHypothesisSourceDrift } from './hypotheses/source.ts';
export interface HypothesisScan {
  repository: string;
  pipeline: string;
  policy: ImprovementPolicy;
  targets: HypothesisTarget[];
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export function detectionPolicy(scan: HypothesisScan): DetectionPolicy {
  return {
    repository: scan.repository,
    pipeline: scan.pipeline,
    windowMs: scan.policy.history_window * 1000,
    threshold: scan.policy.min_roots,
    cooldownMs: scan.policy.cooldown * 1000,
    periodMs: scan.policy.analysis_period * 1000,
  };
}

/** Turns durable, independent evidence into a validated hypothesis, never a patch. */
export class HypothesesService {
  private readonly deps: {
    detection: DetectionService;
    state: ImprovementStateService;
    analysis: AnalysisService;
    validate: (value: unknown, context: ValidationContext) => AnalysisResponse;
    sourceVersions?: (scope: { repository: string; pipeline: string }) => Record<string, string>;
  };
  constructor(deps: HypothesesService['deps']) {
    this.deps = deps;
  }

  async scan(scan: HypothesisScan, signal?: AbortSignal): Promise<void> {
    if (scan.policy.mode === 'off' || signal?.aborted) return;
    const policy = detectionPolicy(scan);
    // Finish durable work first. The executor itself never resends an uncertain call.
    for (const claim of this.deps.detection.claims()) {
      if (
        claim.snapshot.repository !== scan.repository ||
        claim.snapshot.pipeline !== scan.pipeline
      )
        continue;
      const saved = this.saved(scan.repository, `detected:${digest(claim.id)}`);
      if (saved?.stage === 'rejected') {
        this.deps.detection.reject(claim.id, 'improvements.hypothesis_rejected');
        continue;
      }
      const hypothesis = saved?.entities.find((entity) => entity.kind === 'hypothesis');
      if (hypothesis && ['claimed', 'sent'].includes(claim.status)) {
        this.deps.detection.updateClaim(claim.id, claim.status, {
          status: 'completed',
          result: { hypothesisId: hypothesis.id },
        });
        continue;
      }
      if (claim.status === 'claimed' || claim.status === 'sent')
        await this.process(claim, scan, signal);
    }
    for (const pattern of this.deps.detection.selectPatterns(policy)) {
      if (signal?.aborted) break;
      if (pattern.status !== 'eligible') continue;
      const claim = this.deps.detection.claim(pattern.patternKey, policy);
      if (claim) await this.process(claim, scan, signal);
    }
  }

  private async process(
    claim: DetectionClaim,
    scan: HypothesisScan,
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) return;
    claim = this.deps.detection.claims().find((item) => item.id === claim.id) ?? claim;
    if (!['claimed', 'sent'].includes(claim.status)) return;
    const id = `detected:${digest(claim.id)}`;
    const analysis = this.deps.analysis.get(id);
    if (!analysis || analysis.status === 'refused') {
      const fresh = this.deps.detection.refresh(claim, detectionPolicy(scan));
      if (!fresh) return;
      claim = fresh;
    }
    if (this.unavailable(claim, scan)) return;
    const facts = [...new Map(claim.snapshot.facts.map((fact) => [fact.rootId, fact])).values()];
    const saved = this.saved(scan.repository, id);
    const problem =
      saved?.entities.find((entity) => entity.kind === 'problem') ??
      hypothesisProblem(
        id,
        claim,
        scan.policy.revision,
        facts,
        this.deps.sourceVersions?.(scan) ?? {},
      );
    try {
      const record = this.recorder(id, scan);
      if (saved && !['observed', 'analyzing', 'hypothesis'].includes(saved.stage)) return;
      if (!saved) record(1, { type: 'observe', entity: problem });
      if (!saved || saved.stage === 'observed') record((saved?.rev ?? 1) + 1, { type: 'analyze' });
      if (markHypothesisSourceDrift(problem, claim, scan.policy.revision, this.deps)) return;
      if (
        claim.status === 'claimed' &&
        !this.deps.detection.updateClaim(claim.id, 'claimed', { status: 'sent' })
      )
        return;
      const result = await this.analyze(problem, facts, claim, scan, signal);
      const current = this.saved(scan.repository, id);
      const latest = this.deps.detection.claims().find((item) => item.id === claim.id);
      if (latest?.status !== 'sent' || current?.stage !== 'analyzing') return;
      if (markHypothesisSourceDrift(problem, latest, scan.policy.revision, this.deps)) return;
      if (result.status !== 'completed') {
        if (result.status === 'refused') {
          this.deps.detection.updateClaim(claim.id, 'sent', {
            status: 'sent',
            reason: result.reason?.code,
          });
          return;
        }
        this.deps.state.failCurrent(
          { repository: scan.repository, id },
          `${id}:failed`,
          result.reason ?? { code: 'improvements.analysis_failed' },
        );
        this.deps.detection.updateClaim(claim.id, 'sent', {
          status: 'failed',
          reason: result.reason?.code,
        });
        return;
      }
      const response = this.validateResponse(result.response, problem, scan, facts);
      const hypothesisId = this.saveHypothesis(
        problem,
        response,
        facts,
        scan,
        current.rev + 1,
        record,
      );
      this.deps.detection.updateClaim(claim.id, 'sent', {
        status: 'completed',
        result: { hypothesisId },
      });
    } catch {
      this.fail(id, claim, scan);
    }
  }

  private recorder(id: string, scan: HypothesisScan) {
    return (revision: number, event: ImprovementEvent, intent?: ImprovementCommand['intent']) =>
      this.deps.state.record({
        id,
        repository: scan.repository,
        pipeline: scan.pipeline,
        policyRevision: scan.policy.revision,
        expectedRevision: revision - 1,
        eventId: `${id}:${revision}`,
        event,
        ...(intent ? { intent } : {}),
      });
  }

  private validateResponse(
    value: unknown,
    problem: Problem,
    scan: HypothesisScan,
    facts: TerminalFact[],
  ) {
    return this.deps.validate(value, {
      repository: scan.repository,
      pipeline: scan.pipeline,
      patternId: problem.patternKey,
      sources: facts.map((fact) => ({ sourceId: fact.id, rootId: fact.rootId })),
      minIndependentRoots: scan.policy.min_roots,
      targets: scan.targets,
      changes: scan.policy.changes,
    });
  }

  private unavailable(claim: DetectionClaim, scan: HypothesisScan): boolean {
    if (!scan.policy.unavailableReason) return false;
    this.deps.detection.updateClaim(claim.id, claim.status, {
      status: claim.status,
      reason: scan.policy.unavailableReason.code,
    });
    return true;
  }

  private analyze(
    problem: Problem,
    facts: TerminalFact[],
    claim: DetectionClaim,
    scan: HypothesisScan,
    signal?: AbortSignal,
  ) {
    return this.deps.analysis.run(
      {
        id: problem.improvementId,
        repository: problem.repository,
        pipeline: problem.pipeline,
        policyRevision: scan.policy.revision,
        patternId: problem.patternKey,
        ...(scan.policy.agent && scan.policy.model
          ? {
              selection: {
                agent: scan.policy.agent,
                provider: scan.policy.provider,
                model: scan.policy.model,
              },
            }
          : {}),
        facts: facts.map((fact) => ({
          sourceId: fact.id,
          rootId: fact.rootId,
          step: fact.step,
          reason: fact.reason,
          at: fact.at,
          evidenceRef: fact.evidenceRef,
        })),
      },
      signal,
      () => {
        const latest = this.deps.detection.claims().find((item) => item.id === claim.id);
        const state = this.saved(scan.repository, problem.improvementId);
        if (latest?.status !== 'sent') return false;
        if (state?.stage === 'paused' && state.suspended?.from === 'analyzing') return 'paused';
        return (
          state?.stage === 'analyzing' &&
          !analysisSourceChanged(problem, this.deps.sourceVersions) &&
          this.deps.detection.freshSnapshot(latest, detectionPolicy(scan))?.facts.length ===
            facts.length
        );
      },
    );
  }

  private saveHypothesis(
    problem: Problem,
    response: AnalysisResponse,
    facts: TerminalFact[],
    scan: HypothesisScan,
    revision: number,
    record: (
      revision: number,
      event: ImprovementEvent,
      intent?: ImprovementCommand['intent'],
    ) => unknown,
  ): string {
    const hypothesisId = `${problem.improvementId}:hypothesis`;
    // The observed problem's provenance is immutable; sourceIds below identify the fresh subset.
    record(
      revision,
      {
        type: 'hypothesize',
        entity: {
          repository: problem.repository,
          pipeline: problem.pipeline,
          policyRevision: scan.policy.revision,
          improvementId: problem.improvementId,
          kind: 'hypothesis',
          id: hypothesisId,
          sourceVersions: problem.sourceVersions,
          sourceRootIds: problem.sourceRootIds,
          evidenceRootIds: citedRoots(facts, response.sourceIds),
          rev: revision,
          problemId: problem.id,
          expectedSignal: `${response.predictedSignal.code}:${response.predictedSignal.direction}`,
          ...response,
        },
      },
      scan.policy.mode === 'automatic_probes'
        ? { id: `handoff:${hypothesisId}`, kind: 'generation', payload: { hypothesisId } }
        : undefined,
    );
    return hypothesisId;
  }

  private fail(id: string, claim: DetectionClaim, scan: HypothesisScan): void {
    const current = this.saved(scan.repository, id);
    if (current && !['observed', 'analyzing'].includes(current.stage)) return;
    if (current) {
      this.deps.state.failCurrent({ repository: scan.repository, id }, `${id}:invalid`, {
        code: 'improvements.analysis_invalid',
      });
    }
    const latest = this.deps.detection.claims().find((item) => item.id === claim.id);
    if (!latest || !['claimed', 'sent'].includes(latest.status)) return;
    this.deps.detection.updateClaim(claim.id, latest.status, {
      status: 'failed',
      reason: 'improvements.analysis_invalid',
    });
  }

  private saved(repository: string, id: string) {
    try {
      return this.deps.state.show({ repository, id }).state;
    } catch {
      return undefined;
    }
  }
}
