import { conflict, invalid, notFound, unavailable } from '../../../platform/errors/index.ts';
import { transition } from '../machine/index.ts';
import type { ImprovementPolicyPort } from '../ports/index.ts';
import type { ImprovementStateRepository } from '../repositories/index.ts';
import { canonical } from '../types/canonical.ts';
import type {
  ImprovementCommand,
  ImprovementDetail,
  ImprovementListQuery,
  ImprovementPage,
  ImprovementState,
} from '../types/index.ts';
import { validateEntity } from './validate.ts';

function resolvePolicy(
  policy: ImprovementPolicyPort,
  command: ImprovementCommand,
  current: ImprovementState | undefined,
  safeControl: boolean,
): ReturnType<ImprovementPolicyPort['resolve']> {
  try {
    return policy.resolve(command);
  } catch (error) {
    // Broken configuration must not trap an existing operation in an active state.
    if (!safeControl || !current) throw error;
    return { mode: 'off' as const, revision: current.policyRevision };
  }
}

export class ImprovementStateService {
  private readonly dependencies: {
    repository: ImprovementStateRepository;
    policy: ImprovementPolicyPort;
    now: () => number;
    publish?: import('../ports/index.ts').ImprovementsPublishPort;
  };
  constructor(dependencies: {
    repository: ImprovementStateRepository;
    policy: ImprovementPolicyPort;
    now: () => number;
    publish?: import('../ports/index.ts').ImprovementsPublishPort;
  }) {
    this.dependencies = dependencies;
  }

  list(query: ImprovementListQuery): ImprovementPage {
    if (
      !query.repository ||
      !Number.isSafeInteger(query.limit ?? 50) ||
      (query.limit ?? 50) < 1 ||
      (query.limit ?? 50) > 100 ||
      !Number.isSafeInteger(query.offset ?? 0) ||
      (query.offset ?? 0) < 0 ||
      [query.updatedFrom, query.updatedTo].some(
        (at) => at !== undefined && (!Number.isSafeInteger(at) || at < 0),
      ) ||
      (query.updatedFrom !== undefined &&
        query.updatedTo !== undefined &&
        query.updatedFrom >= query.updatedTo)
    )
      throw invalid('improvements.page', 'Invalid improvement page');
    return this.dependencies.repository.list(query);
  }

  show(query: { repository: string; id: string }): ImprovementDetail {
    const state = this.dependencies.repository.find(query.id);
    if (!state || state.repository !== query.repository)
      throw notFound('improvements.missing', 'Improvement not found');
    return this.dependencies.repository.detail(state);
  }

  metadata(query: ImprovementListQuery) {
    return this.dependencies.repository.metadata(query);
  }

  /** Safe control after an effect: resolve the current revision instead of its admission policy. */
  failCurrent(
    query: { repository: string; id: string },
    eventId: string,
    reason: import('../types/index.ts').ImprovementReason,
  ): ImprovementState {
    const current = this.show(query).state;
    let policyRevision = current.policyRevision;
    try {
      policyRevision = this.dependencies.policy.resolve(current).revision || policyRevision;
    } catch {
      // record() permits safe controls under the durable revision for broken configuration.
    }
    return this.record({
      id: current.id,
      repository: current.repository,
      pipeline: current.pipeline,
      expectedRevision: current.rev,
      policyRevision,
      eventId,
      event: { type: 'fail', reason },
    });
  }

  /** The operator's cancel: terminal for this improvement only, from any non-terminal stage. */
  cancelCurrent(
    query: { repository: string; id: string; expectedRevision?: number },
    eventId: string,
    reason: import('../types/index.ts').ImprovementReason,
  ): ImprovementState {
    const current = this.show(query).state;
    if (current.stage === 'cancelled') return current;
    if (query.expectedRevision !== undefined && query.expectedRevision !== current.rev)
      throw conflict('improvements.revision', 'Improvement revision conflict');
    let policyRevision = current.policyRevision;
    try {
      policyRevision = this.dependencies.policy.resolve(current).revision || policyRevision;
    } catch {
      // record() permits safe controls under the durable revision for broken configuration.
    }
    return this.record({
      id: current.id,
      repository: current.repository,
      pipeline: current.pipeline,
      expectedRevision: current.rev,
      policyRevision,
      eventId,
      event: { type: 'cancel', reason },
    });
  }

  /** An exact durable replay needs neither fresh discovery nor another policy decision. */
  pauseCurrent(query: {
    repository: string;
    id: string;
    expectedRevision: number;
  }): ImprovementState {
    const current = this.show(query).state;
    if (query.expectedRevision !== current.rev)
      throw conflict('improvements.revision', 'Improvement revision conflict');
    let policyRevision = current.policyRevision;
    try {
      policyRevision = this.dependencies.policy.resolve(current).revision || policyRevision;
    } catch {
      /* Safe controls keep the durable policy revision when config is broken. */
    }
    return this.record({
      ...current,
      policyRevision,
      expectedRevision: query.expectedRevision,
      eventId: `operator-pause:${current.id}:${query.expectedRevision}`,
      event: { type: 'pause', reason: { code: 'paused_by_operator' } },
    });
  }

  /** An exact durable replay needs neither fresh discovery nor another policy decision. */
  replay(command: ImprovementCommand): ImprovementState | null {
    const previous = this.dependencies.repository.event(command.eventId);
    if (!previous) return null;
    if (previous.fingerprint !== canonical(command))
      throw conflict('improvements.event', 'Improvement event conflict');
    return previous.result;
  }

  /** Domain input for future executors, deliberately not a transport set-state operation. */
  record(
    command: ImprovementCommand,
    writeEffect?: () => void,
    replayEffect?: () => ImprovementState | undefined,
  ): ImprovementState {
    const { repository, policy, now } = this.dependencies;
    const fingerprint = canonical(command);
    const result = repository.transaction(() => {
      const effectReplay = replayEffect?.();
      if (effectReplay) return effectReplay;
      const previous = this.replay(command);
      if (previous) return previous;
      this.validateCommand(command);
      const current = repository.find(command.id);
      if (
        current &&
        (current.repository !== command.repository || current.pipeline !== command.pipeline)
      )
        throw conflict('improvements.scope', 'Improvement scope mismatch');
      if ((current?.rev ?? 0) !== command.expectedRevision)
        throw conflict('improvements.revision', 'Improvement revision conflict');
      const rejection =
        command.event.type === 'decide' && command.event.entity.outcome === 'rejected';
      const safeControl =
        rejection || ['pause', 'wait', 'cancel', 'stale', 'fail'].includes(command.event.type);
      let effective = resolvePolicy(policy, command, current, safeControl);
      if (safeControl && current && effective.revision === '')
        effective = { ...effective, mode: 'off', revision: current.policyRevision };
      if (rejection && current) effective = { ...effective, revision: current.policyRevision };
      if (effective.revision !== command.policyRevision)
        throw conflict('improvements.policy', 'Improvement policy revision conflict');
      if (effective.unavailableReason && !safeControl)
        throw unavailable('improvements.policy', 'Improvement policy is unavailable');
      if (
        command.event.type === 'hypothesize' &&
        command.intent &&
        effective.mode !== 'automatic_probes'
      )
        throw unavailable('improvements.policy', 'Policy permits hypotheses only');
      const at = now();
      if (!Number.isFinite(at)) throw invalid('improvements.command', 'Invalid improvement time');
      const base: ImprovementState = current ?? {
        id: command.id,
        repository: command.repository,
        pipeline: command.pipeline,
        rev: 0,
        policyRevision: command.policyRevision,
        stage: 'observed',
        entities: [],
        createdAt: at,
        updatedAt: at,
      };
      const versioned = {
        ...base,
        rev: base.rev + 1,
        policyRevision: command.policyRevision,
        updatedAt: at,
      };
      if ('entity' in command.event) validateEntity(command.event.entity, versioned);
      let result: ImprovementState;
      if (command.event.type === 'observe') {
        if (current) throw invalid('improvements.observe', 'Improvement already exists');
        if (effective.mode === 'off')
          throw unavailable('improvements.policy', 'Improvement policy is off');
        result = { ...versioned, entities: [command.event.entity] };
      } else {
        if (!current) throw notFound('improvements.missing', 'Improvement not found');
        result = transition(versioned, command.event, effective.mode);
      }
      repository.write(command, fingerprint, result);
      writeEffect?.();
      return result;
    });
    this.dependencies.publish?.changed();
    return result;
  }

  private validateCommand(command: ImprovementCommand): void {
    if (command.event.type === 'candidate' && !command.event.entity.provenance)
      throw invalid('improvements.candidate', 'New candidate requires operation provenance');
    if (
      !command.id ||
      !command.eventId ||
      !command.repository ||
      !command.pipeline ||
      !command.policyRevision ||
      !Number.isSafeInteger(command.expectedRevision) ||
      command.expectedRevision < 0
    )
      throw invalid('improvements.command', 'Invalid improvement command');
    if ('reason' in command.event) {
      const { reason } = command.event;
      if (
        typeof reason.code !== 'string' ||
        reason.code.trim().length === 0 ||
        (reason.scope !== undefined &&
          (typeof reason.scope !== 'string' || reason.scope.trim().length === 0)) ||
        [reason.limit, reason.used, reason.requested, reason.nextAt].some(
          (value) => value !== undefined && !Number.isFinite(value),
        ) ||
        ('nextAt' in command.event &&
          command.event.nextAt !== undefined &&
          !Number.isFinite(command.event.nextAt))
      )
        throw invalid('improvements.command', 'Invalid improvement reason or time');
    }
    if (command.intent) {
      const expected = {
        analyze: 'analysis',
        hypothesize: 'generation',
        generate: 'generation',
        probe: 'probe',
        decide: 'decision',
      };
      if (
        !command.intent.id ||
        expected[command.event.type as keyof typeof expected] !== command.intent.kind
      )
        throw invalid('improvements.intent', 'Improvement intent does not match event');
    }
  }
}
