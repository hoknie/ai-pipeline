import type { VerificationReportContext } from '../types/verification/reports.ts';
import type { UnitScope } from '../types/unit/index.ts';
import type {
  PermissionsRefresh,
  RegistryProjectRef,
  SpecialistsRefresh,
  Usage,
} from '../../agents/types/index.ts';
import type { ResolvedConfig, Specialist } from '../../swarm-config/types/index.ts';
import type {
  VerificationStart,
  VerificationScope,
  VerificationCompletion,
  VerificationObservation,
} from '../types/verification/receipt.ts';
import type {
  FailReason,
  Incident,
  PinnedSkill,
  ProposedGroup,
  RemoteBranch,
  Report,
  RunHold,
  RunState,
} from '../types/index.ts';

export type Effect =
  | { kind: 'run_unit_final'; run: string; group: string; seq: number }
  | { kind: 'start_attempt'; run: string; group: string; seq: number }
  | { kind: 'stop_attempt'; run: string; group: string; seq: number; afterReport?: true }
  | { kind: 'commit'; run: string; group: string; stepId: string; summary: string; seq?: number }
  /** Commits the result of the split step into the ref of the run, before the groups start. */
  | { kind: 'commit_split'; run: string; stepId: string; summary: string }
  | { kind: 'merge'; run: string; group: string; updateOnConflict: boolean }
  /** The daemon runs the shell command of a pipeline action. */
  | { kind: 'run_action'; run: string; group: string; seq: number }
  /** The step's chain has no enabled item of the provider of the run: the group fails. */
  | { kind: 'provider_unavailable'; run: string; group: string; reason: FailReason }
  | DeliveryEffect;

/** How a command action ended. */
export type ActionOutcome =
  { kind: 'exit'; code: number } | { kind: 'timeout' } | { kind: 'spawn'; message: string };

export type MergeOutcome =
  | { kind: 'merged'; commit: string | null }
  | { kind: 'conflict'; files: string[] }
  | { kind: 'conflict_updated'; files: string[] }
  | { kind: 'failed'; message: string };

export type { AttemptExit } from '../types/unit/exit.ts';
import type { AttemptExit } from '../types/unit/exit.ts';

export type DeliveryEffect =
  | {
      kind: 'deliver';
      run: string;
      groups: string[];
      force: boolean;
      message: string;
      auto: boolean;
    }
  /** Send the branch of the delivery to the remote repository. */
  | { kind: 'push'; run: string }
  | { kind: 'cleanup'; run: string }
  | { kind: 'prepare_resolve'; run: string; groups: string[]; round: number }
  | { kind: 'finish_resolve'; run: string; groups: string[]; message: string; conflicts: string[] };

export interface DeliveryRequest {
  groups: string[] | null;
  force: boolean;
  files: string[];
  auto: boolean;
}

export type DeliveryResult =
  | {
      kind: 'applied';
      files: string[];
      conflicts: string[];
      commit: string | null;
      userEdits?: string[];
    }
  | { kind: 'refused'; reason: string; files: string[]; conflict?: boolean }
  | { kind: 'failed'; message: string };

export type Event =
  | {
      kind: 'operator_strategy';
      group: string;
      step: string;
      parentRevision: string;
      reason: string;
    }
  | {
      kind: 'attempt_observation';
      group: string;
      seq: number;
      stamp: import('../types/observations/model.ts').ObservationStamp;
      batch?: import('../types/observations/model.ts').ObservationStamp[];
      capabilities?: import('../../agents/types/index.ts').ObservationCapabilities;
    }
  | {
      kind: 'unit_final_finished';
      finalAttempt?: number;
      group: string;
      seq: number;
      receiptIds: string[];
      elapsedMs: number;
      problem?: string;
    }
  | { kind: 'unit_prepare_expired'; scope: import('../types/index.ts').UnitScope }
  | { kind: 'unit_spawn_claimed'; scope: UnitScope }
  | { kind: 'unit_elapsed'; scope: UnitScope; elapsedMs: number }
  | {
      kind: 'unit_writer_exited';
      scope: UnitScope;
      elapsedMs: number;
      outside?: Pick<AttemptExit, 'outsideChanges' | 'outsideChangesUnknown'>;
    }
  | { kind: 'attempt_deferred'; group: string; seq: number }
  | { kind: 'verification_started'; start: VerificationStart }
  | { kind: 'verification_interrupted'; id: string; completion: VerificationCompletion }
  | {
      kind: 'verification_observed';
      id: string;
      scope: VerificationScope;
      observation: VerificationObservation;
    }
  | {
      kind: 'verification_finished';
      id: string;
      scope: VerificationScope;
      completion: VerificationCompletion;
    }
  | { kind: 'conversation_refused'; group: string; seq: number }
  | { kind: 'conversation_unavailable'; group: string; seq: number; reason?: string }
  | { kind: 'report'; group: string; seq: number; report: Report }
  | { kind: 'split_proposed'; seq: number; groups: ProposedGroup[] }
  | { kind: 'attempt_exited'; group: string; seq: number; exit: AttemptExit }
  | { kind: 'attempt_session'; group: string; seq: number; sessionId: string }
  | { kind: 'attempt_usage'; updates: { group: string; seq: number; usage: Usage }[] }
  /** The project of the service registry the run's project is linked to, found while the attempt prepares. */
  | {
      kind: 'registry_project_resolved';
      group: string;
      seq: number;
      registryProject: RegistryProjectRef;
    }
  | { kind: 'timed_out'; group: string; seq: number }
  /** The chain of the group has no enabled item of the provider of the run: the group fails. */
  | { kind: 'provider_unavailable'; group: string; reason: FailReason }
  | { kind: 'action_finished'; group: string; seq: number; outcome: ActionOutcome }
  | { kind: 'message'; group: string; seq: number; text: string }
  /** `reason`: why an observer cancels; it is written to the cancelled groups. */
  | { kind: 'cancel'; group: string | null; reason?: string }
  | {
      kind: 'retry';
      group: string;
      /** Explicit continuation of a saved implementation timeout, not a fresh Retry. */
      continueImplementation?: boolean;
      attemptSeq?: number;
      permissions?: PermissionsRefresh;
      /** The whole specialists of the current configuration; replaces `permissions` when set. */
      specialists?: SpecialistsRefresh;
      /** The run is held in the same transition, so no agent starts (a retry with no free place). */
      hold?: 'frozen';
    }
  | {
      kind: 'answer';
      group: string;
      answer: string;
      by?: 'human' | 'autopilot' | 'observer';
      permissions?: PermissionsRefresh;
    }
  | { kind: 'merge_finished'; group: string; outcome: MergeOutcome }
  | { kind: 'commit_failed'; group: string; message: string; seq?: number }
  | {
      kind: 'commit_succeeded';
      reviewHead?: string;
      group: string;
      seq: number;
      submission?: import('../types/unit-plan/model.ts').UnitSubmission;
    }
  /** The result of the split step is committed; `commit` is the commit in the ref of the run. */
  | { kind: 'split_committed'; commit: string }
  | { kind: 'deliver_requested'; groups: string[] | null; force: boolean; files: string[] }
  | { kind: 'delivered_marked'; groups: string[] | null }
  | { kind: 'delivery_finished'; result: DeliveryResult }
  | { kind: 'delivery_pushed'; remoteBranch: RemoteBranch }
  | { kind: 'delivery_push_failed'; reason: string }
  | { kind: 'resolve_prepared'; conflicts: string[] }
  | { kind: 'run_named'; title: string | null; name: string | null; usage: Usage | null }
  | { kind: 'tags_set'; tags: string[] }
  | { kind: 'title_set'; title: string }
  /** The user turns the automatic delivery of an unfinished run off. */
  | { kind: 'auto_delivery_cancelled' }
  | { kind: 'step_skip'; step: string; skip: boolean }
  /** The variant of the run changes; `config` is the current configuration with the variant applied. */
  | { kind: 'variant_set'; variant: string; config: ResolvedConfig }
  /** The provider of the run changes; null: none. The service has checked that it is known. */
  | { kind: 'provider_set'; provider: string | null }
  | { kind: 'hold'; hold: RunHold | null; operator?: true }
  /** An observer takes the incident; `specialist` is its profile and `pacing` the settings of the window at this moment. */
  | {
      kind: 'repair_start';
      incident: Incident;
      specialist: Specialist;
      pacing: { windowMs: number; intervalMs: number };
    }
  /** The user lets observers take the task (true) or forbids it (false). */
  | { kind: 'repair_allowed'; allowed: boolean }
  /** The open series of repairs of the task ends: `giveUp` hands the task to a person. */
  | { kind: 'repair_series_ended'; giveUp: boolean }
  /** Versions of registry skills chosen for an attempt; a name the run already has keeps its first version. */
  | { kind: 'skills_pinned'; pins: Record<string, PinnedSkill> }
  /** The worktrees and service refs of a finished run are removed; the machine only marks the run. */
  | { kind: 'clean' }
  | { kind: 'interrupted' };

/** What a transition works on: the run, the clock, the collected effects and two flags. */
export interface Ctx {
  readonly verification?: VerificationReportContext;
  readonly unavailableRuntimes?: ReadonlySet<string>;
  readonly state: RunState;
  readonly now: number;
  readonly effects: Effect[];
  /** The whole run was cancelled while its delivery waited for the checks: no automatic delivery follows. */
  checksCancelled: boolean;
  /** A pause ended the repair that went on. */
  pausedRepair: boolean;
}
