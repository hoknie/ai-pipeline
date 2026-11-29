import { randomUUID } from 'node:crypto';
import type { Database } from '../../../platform/sqlite/index.ts';
import { conflict, invalid } from '../../../platform/errors/index.ts';
import type { DetectionRepository } from '../repositories/detection.ts';
import { canonical } from '../types/canonical.ts';
import { patternKey, selectPattern } from '../types/detection.ts';
import type {
  DetectionClaim,
  DetectionPolicy,
  DetectedPattern,
  TerminalPage,
} from '../types/detection.ts';

export class DetectionService {
  private readonly deps: { database: Database; repository: DetectionRepository; now: () => number };
  constructor(deps: { database: Database; repository: DetectionRepository; now: () => number }) {
    this.deps = deps;
  }
  recordTerminal(page: TerminalPage): { inserted: number; watermark: number } {
    if (!page.stream.trim() || !Number.isSafeInteger(page.watermark) || page.watermark < 0)
      throw invalid('improvements.page', 'Invalid terminal page watermark');
    return this.deps.database.transaction(() => {
      let inserted = 0;
      for (const fact of page.facts) {
        if (
          ![
            fact.id,
            fact.rootId,
            fact.repository,
            fact.pipeline,
            fact.step,
            fact.evidenceRef,
          ].every((v) => typeof v === 'string' && v.trim()) ||
          !Number.isFinite(fact.at)
        )
          throw invalid('improvements.fact', 'Invalid terminal fact');
        const previous = this.deps.repository.fact(fact.id);
        if (previous && canonical(previous) !== canonical(fact))
          throw conflict('improvements.fact', 'Terminal fact identity conflict');
        if (!previous) {
          this.deps.repository.writeFact(fact, patternKey(fact));
          inserted++;
        }
      }
      this.deps.repository.writeWatermark(page.stream, page.watermark);
      return { inserted, watermark: this.deps.repository.watermark(page.stream)! };
    });
  }
  watermark(stream: string): number | undefined {
    return this.deps.repository.watermark(stream);
  }
  selectPatterns(policy: DetectionPolicy, now = this.deps.now()): DetectedPattern[] {
    this.validatePolicy(policy);
    const groups = new Map<string, DetectedPattern['facts']>();
    for (const fact of this.deps.repository.facts(policy, now)) {
      if (
        fact.origin !== 'ordinary' ||
        !['review_return', 'rejection', 'apply_conflict', 'attempt_limit'].includes(fact.reason)
      )
        continue;
      const key = patternKey(fact);
      const facts = groups.get(key) ?? [];
      facts.push(fact);
      groups.set(key, facts);
    }
    return [...groups].map(([key, facts]) =>
      selectPattern(facts, this.deps.repository.memory(key), policy, now),
    );
  }
  claim(key: string, policy: DetectionPolicy, now = this.deps.now()): DetectionClaim | undefined {
    // The structured response accepts at most 100 independent sources.
    if (policy.threshold > 100) return undefined;
    return this.deps.database.transaction(() => {
      const snapshot = this.selectPatterns(policy, now).find(
        (pattern) => pattern.patternKey === key,
      );
      if (!snapshot || snapshot.status !== 'eligible') return undefined;
      const memory = this.deps.repository.memory(key);
      const rejectionExcludedRoots = memory.rejected ? [...memory.rejectedRoots] : [];
      // Bound the durable input before consuming roots, prioritizing fresh evidence.
      const fresh = new Set(snapshot.newRootIds);
      const facts = [...new Map(snapshot.facts.map((fact) => [fact.rootId, fact])).values()]
        .sort((a, b) => Number(fresh.has(b.rootId)) - Number(fresh.has(a.rootId)))
        .slice(0, 100);
      snapshot.facts = facts;
      snapshot.sourceRootIds = facts.map((fact) => fact.rootId).sort();
      snapshot.newRootIds = snapshot.sourceRootIds.filter((root) => fresh.has(root));
      memory.generation++;
      memory.cooldownUntil = now + policy.cooldownMs;
      memory.usedRoots = [...new Set([...memory.usedRoots, ...snapshot.sourceRootIds])];
      // An unsent claim must not lift signature-wide rejection suppression.
      const claim: DetectionClaim = {
        id: canonical([key, memory.generation, randomUUID()]),
        patternKey: key,
        at: now,
        cooldownUntil: memory.cooldownUntil,
        snapshot,
        rejectionExcludedRoots,
        status: 'claimed',
      };
      this.deps.repository.writeMemory(memory);
      this.deps.repository.writeClaim(claim);
      return claim;
    });
  }
  claims(): DetectionClaim[] {
    return this.deps.repository.claims();
  }
  /** Deferred unsent evidence must still satisfy today's window and threshold. */
  current(claim: DetectionClaim, policy: DetectionPolicy): boolean {
    return this.freshSnapshot(claim, policy) !== undefined;
  }
  /** Use this single snapshot for both dispatch and structured-response validation. */
  freshSnapshot(claim: DetectionClaim, policy: DetectionPolicy): DetectedPattern | undefined {
    this.validatePolicy(policy);
    if (policy.threshold > 100) return undefined;
    const now = this.deps.now();
    const facts = claim.snapshot.facts.filter(
      (fact) => fact.at > now - policy.windowMs && fact.at <= now,
    );
    const sourceRootIds = [...new Set(facts.map((fact) => fact.rootId))].sort();
    if (sourceRootIds.length < policy.threshold) return undefined;
    const excluded =
      claim.rejectionExcludedRoots ?? this.deps.repository.memory(claim.patternKey).rejectedRoots;
    if (
      excluded.length &&
      sourceRootIds.filter((root) => !excluded.includes(root)).length < policy.threshold
    )
      return undefined;
    return {
      ...claim.snapshot,
      facts,
      sourceRootIds,
      newRootIds: claim.snapshot.newRootIds.filter((root) => sourceRootIds.includes(root)),
      threshold: policy.threshold,
    };
  }
  /** Compare-and-set before any external effect; sent is never automatically replayed. */
  refresh(claim: DetectionClaim, policy: DetectionPolicy): DetectionClaim | undefined {
    const snapshot = this.freshSnapshot(claim, policy);
    const next = this.updateClaim(claim.id, claim.status, {
      status: claim.status,
      ...(snapshot ? { snapshot } : { reason: 'improvements.insufficient_roots' }),
    });
    return snapshot ? next : undefined;
  }
  updateClaim(
    id: string,
    expected: DetectionClaim['status'],
    update: Pick<DetectionClaim, 'status'> &
      Partial<Pick<DetectionClaim, 'reason' | 'result' | 'snapshot'>>,
  ): DetectionClaim | undefined {
    return this.deps.database.transaction(() => {
      const claim = this.deps.repository.claim(id);
      if (!claim || claim.status !== expected) return undefined;
      const next = { ...claim, ...update };
      if (next.status === 'completed') {
        delete next.reason;
        const memory = this.deps.repository.memory(claim.patternKey);
        if (
          memory.rejected &&
          memory.rejectedRoots.every((root) => claim.rejectionExcludedRoots?.includes(root))
        ) {
          memory.rejected = false;
          this.deps.repository.writeMemory(memory);
        }
      }
      this.deps.repository.writeClaim(next);
      return next;
    });
  }
  reject(id: string, reason: string): void {
    if (!reason.trim()) throw invalid('improvements.rejection', 'Rejection reason required');
    this.deps.database.transaction(() => {
      const claim = this.deps.repository.claim(id);
      if (!claim) throw invalid('improvements.claim', 'Unknown detection claim');
      const memory = this.deps.repository.memory(claim.patternKey);
      if (claim.status === 'rejected') return;
      memory.rejected = true;
      memory.rejectedRoots = [...new Set([...memory.rejectedRoots, ...memory.usedRoots])];
      this.deps.repository.writeMemory(memory);
      this.deps.repository.writeClaim({ ...claim, status: 'rejected', reason });
    });
  }
  resetRejection(key: string, audit: { actor: string; reason: string }): void {
    if (!audit.actor.trim() || !audit.reason.trim())
      throw invalid('improvements.reset', 'Reset audit required');
    this.deps.database.transaction(() => {
      const memory = this.deps.repository.memory(key);
      memory.rejected = false;
      // Reset only rejection suppression: cooldown and replay protection remain intact.
      this.deps.repository.writeMemory(memory);
      this.deps.repository.writeReset(key, audit.actor, audit.reason, this.deps.now());
    });
  }
  private validatePolicy(policy: DetectionPolicy): void {
    if (
      !Number.isFinite(policy.windowMs) ||
      policy.windowMs <= 0 ||
      !Number.isInteger(policy.threshold) ||
      policy.threshold < 2 ||
      !Number.isFinite(policy.cooldownMs) ||
      policy.cooldownMs < 0
    )
      throw invalid('improvements.detection_policy', 'Invalid detection policy');
  }
}
