import { randomUUID } from 'node:crypto';
import { conflict, invalid } from '../../../../platform/errors/index.ts';
import type { Database } from '../../../../platform/sqlite/index.ts';
import type {
  ImprovementDecisionAuthorizationPort,
  ImprovementDecisionComparisonPort,
  ImprovementDecisionEditorPort,
} from '../../ports/decisions.ts';
import type {
  DecisionAction,
  DecisionAuthorization,
  DecisionCommand,
  DecisionContext,
  DecisionControlCommand,
  DecisionPreview,
  DecisionReceipt,
} from '../../types/decisions.ts';
import type { ImprovementDecisionsRepository } from '../../repositories/decisions.ts';
import type { GenerationRepository } from '../../repositories/generation.ts';
import type { ProbeIntentsRepository } from '../../repositories/probe-intents.ts';
import type { ImprovementStateService } from '../state.ts';
import { canonical } from '../../types/canonical.ts';
import { publishDecision } from './publication.ts';
import { buildDecisionPreview, decisionBinding, decisionSubjectBinding } from './preview.ts';
import { showDecisionPreview } from './previews.ts';
import type { DecisionPreviewsRepository } from '../../repositories/decision-previews.ts';
import { replayLocked } from './replay.ts';
import { decisionPublication } from './audit.ts';
import { showRejectionPreview } from './rejection.ts';

export interface DecisionDependencies {
  previews: DecisionPreviewsRepository;
  suppressionThreshold?: (hypothesis: import('../../types/entities.ts').Hypothesis) => number;
  database: Database;
  repository: ImprovementDecisionsRepository;
  generation: GenerationRepository;
  probes: ProbeIntentsRepository;
  state: ImprovementStateService;
  editor: ImprovementDecisionEditorPort;
  comparison: ImprovementDecisionComparisonPort;
  authorization: ImprovementDecisionAuthorizationPort;
  now: () => number;
}

export class ImprovementDecisionsService {
  private readonly deps: DecisionDependencies;
  constructor(deps: DecisionDependencies) {
    this.deps = deps;
  }

  active(repository: string) {
    return this.deps.repository.active(repository);
  }
  async history(input: { repository: string; proposalId: string }, context: DecisionContext) {
    const binding = this.binding(input);
    await this.deps.authorization.authorize(
      context,
      this.authorization(
        'read',
        {
          ...input,
          expectedRevision: binding.state.rev,
          previewDigest: '',
          requestId: '',
        },
        binding.pipeline,
        binding.proposal.sourceRootIds,
      ),
    );
    return this.deps.repository.history(input.proposalId);
  }

  /** Managed publications have no in-flight external effects to recover or replay. */
  recover(): void {
    /* SQLite commits overlay, machine event and audit together. */
  }

  async preview(input: { repository: string; proposalId: string }, context: DecisionContext) {
    const binding = this.binding(input);
    await this.deps.authorization.authorize(
      context,
      this.authorization(
        'read',
        {
          repository: input.repository,
          proposalId: input.proposalId,
          expectedRevision: binding.state.rev,
          previewDigest: '',
          requestId: '',
        },
        binding.state.pipeline,
        binding.proposal.sourceRootIds,
      ),
    );
    const preview = await showDecisionPreview(this.deps, binding);
    await this.deps.authorization.authorize(
      context,
      this.authorization(
        'read',
        {
          ...input,
          expectedRevision: binding.state.rev,
          previewDigest: '',
          requestId: '',
        },
        binding.pipeline,
        binding.proposal.sourceRootIds,
      ),
    );
    this.deps.previews.save(preview);
    return preview;
  }

  /** Rejection binds the already displayed revision, not renewed acceptance eligibility. */
  async rejectionPreview(command: DecisionCommand, context: DecisionContext) {
    this.validate(command, 'reject');
    return showRejectionPreview(this.deps, command, context);
  }

  async decide(
    command: DecisionCommand & { outcome: 'accepted' | 'rejected' },
    context: DecisionContext,
  ): Promise<DecisionReceipt> {
    const action = command.outcome === 'accepted' ? 'accept' : 'reject';
    this.validate(command, action);
    const binding = this.binding(command);
    const input = this.authorization(
      action,
      command,
      binding.pipeline,
      binding.proposal.sourceRootIds,
    );
    const { actor } = await this.deps.authorization.authorize(context, input);
    const fingerprint = this.fingerprint(action, command);
    const replay = this.replay(command, action, fingerprint);
    if (replay) return replay;
    const preview =
      action === 'reject'
        ? this.deps.previews.find(command.proposalId, command.previewDigest)
        : await buildDecisionPreview(
            decisionBinding(this.deps.repository, this.deps.state, this.deps.probes, command),
            this.deps.comparison,
            this.deps.editor,
          );
    if (
      !preview ||
      preview.repository !== command.repository ||
      preview.proposalId !== command.proposalId ||
      preview.expectedRevision !== command.expectedRevision ||
      preview.previewDigest !== command.previewDigest
    )
      throw conflict('improvements.preview', 'Proposal preview is stale');
    await this.deps.authorization.confirm(context, input);
    const concurrent = this.replay(command, action, fingerprint);
    if (concurrent) return concurrent;
    const receipt = this.receipt(action, command, actor, preview);
    return publishDecision(this.deps, binding, receipt, fingerprint, command.outcome);
  }

  async rollback(command: DecisionControlCommand, context: DecisionContext) {
    return this.control('rollback', command, context);
  }
  async show(input: { repository: string; decisionId: string }, context: DecisionContext) {
    const receipt = this.deps.repository.receipt(input.decisionId);
    if (!receipt) throw invalid('improvements.decision', 'Decision not available');
    await this.history({ repository: input.repository, proposalId: receipt.proposalId }, context);
    return receipt;
  }
  async reset(command: DecisionControlCommand, context: DecisionContext) {
    return this.control('reset', command, context);
  }

  private async control(
    action: 'rollback' | 'reset',
    command: DecisionControlCommand,
    context: DecisionContext,
  ) {
    const original = this.deps.repository.receipt(command.decisionId);
    if (!original || original.action !== (action === 'rollback' ? 'accept' : 'reject'))
      throw invalid('improvements.decision', 'Decision not available for this action');
    const inputCommand = { ...command, proposalId: original.proposalId };
    this.validate(inputCommand, action);
    const binding = this.binding(inputCommand);
    const input = this.authorization(
      action,
      inputCommand,
      binding.pipeline,
      binding.proposal.sourceRootIds,
    );
    const { actor } = await this.deps.authorization.authorize(context, input);
    const fingerprint = this.fingerprint(action, inputCommand);
    const replay = this.replay(inputCommand, action, fingerprint);
    if (replay) return replay;
    if (
      command.previewDigest !== original.previewDigest ||
      command.expectedRevision !== original.expectedRevision
    )
      throw conflict('improvements.preview', 'Decision preview is stale');
    await this.deps.authorization.confirm(context, input);
    const concurrent = this.replay(inputCommand, action, fingerprint);
    if (concurrent) return concurrent;
    const receipt = {
      ...this.receipt(action, inputCommand, actor, original.preview),
      decisionId: original.id,
      ...(action === 'rollback'
        ? {
            publication: decisionPublication(original.preview, true),
          }
        : {}),
    };
    return this.deps.database.transaction(() => {
      const prior = replayLocked(this.deps, receipt, fingerprint);
      if (prior) return prior;
      this.deps.repository.writeReceipt(receipt, fingerprint);
      if (action === 'rollback') {
        const active = this.active(command.repository);
        if (
          !active.some((o) => o.decisionId === original.id) ||
          active.some((o) => o.sourceVersions[`managed:${original.id}`] !== undefined)
        )
          throw conflict('improvements.target', 'Accepted version is no longer active');
        this.deps.editor.verify(original.preview);
        this.deps.repository.deleteOverlay(original.id);
      } else this.deps.repository.writeReset(original.id, receipt.id);
      return receipt;
    });
  }

  private binding(input: { repository: string; proposalId: string }) {
    return decisionSubjectBinding(this.deps.repository, this.deps.state, input);
  }
  private authorization(
    action: DecisionAction | 'read',
    command: DecisionCommand & { decisionId?: string },
    pipeline: string,
    roots: string[],
  ): DecisionAuthorization {
    return {
      action,
      repository: command.repository,
      pipeline,
      proposalId: command.proposalId,
      expectedRevision: command.expectedRevision,
      previewDigest: command.previewDigest,
      requestId: command.requestId,
      sourceRootIds: roots,
      ...(command.reason !== undefined ? { reason: command.reason } : {}),
      ...(command.decisionId !== undefined ? { decisionId: command.decisionId } : {}),
    };
  }
  private fingerprint(action: DecisionAction, command: DecisionCommand) {
    return canonical({
      action,
      proposalId: command.proposalId,
      repository: command.repository,
      expectedRevision: command.expectedRevision,
      previewDigest: command.previewDigest,
      reason: command.reason ?? null,
    });
  }
  private replay(command: DecisionCommand, action: DecisionAction, fingerprint: string) {
    return this.deps.database.transaction(() =>
      replayLocked(this.deps, { ...command, action }, fingerprint),
    );
  }
  private receipt(
    action: DecisionAction,
    command: DecisionCommand,
    actor: string,
    preview: DecisionPreview,
  ): DecisionReceipt {
    const at = this.deps.now();
    if (!actor || !Number.isFinite(at))
      throw invalid('improvements.actor', 'Invalid decision authority');
    return {
      id: randomUUID(),
      action,
      actor,
      at,
      requestId: command.requestId,
      proposalId: command.proposalId,
      improvementId: preview.improvementId,
      expectedRevision: command.expectedRevision,
      previewDigest: command.previewDigest,
      ...(command.reason !== undefined ? { reason: command.reason } : {}),
      preview,
      ...(action === 'accept'
        ? {
            publication: decisionPublication(preview),
          }
        : {}),
    };
  }
  private validate(command: DecisionCommand, action: DecisionAction) {
    if (
      !command.repository ||
      !command.proposalId ||
      !command.requestId ||
      !command.previewDigest ||
      !Number.isSafeInteger(command.expectedRevision) ||
      command.expectedRevision < 1 ||
      (command.reason !== undefined && (action !== 'reject' || typeof command.reason !== 'string'))
    )
      throw invalid('improvements.command', 'Invalid decision command');
  }
}
