import { rejected } from '../../../../platform/errors/index.ts';
import {
  readVerificationHandoff,
  verifyVerificationHandoff,
} from '../../../../platform/git/verification/handoff.ts';
import type { Event } from '../../machine/index.ts';
import { verifySnapshotSubmission } from '../../../../platform/git/verification/snapshot.ts';
import { findGroup, validateCycleReport, type RunState } from '../../types/index.ts';
import { compareVerificationFingerprints } from '../../types/verification/fingerprint.ts';
import {
  collectVerificationHandoffInputs,
  collectVerificationInputs,
} from '../effects/verification-inputs/collect.ts';
import { worktreePath } from '../effects/worktrees.ts';
import type { VerificationPreflight } from '../engine.ts';
import { prepareVerificationReport } from './report-preflight.ts';
import type { RunVerificationDependencies } from './service.ts';
import type { VerificationInputOptions } from '../../types/verification/input-options.ts';
import type { VerificationFingerprint } from '../../types/verification/fingerprint.ts';
import { verificationInputRevisions } from '../../types/verification/scope/current.ts';
import type { UnitSubmission } from '../../types/unit-plan/model.ts';

type Prepared = NonNullable<Awaited<ReturnType<VerificationPreflight['prepare']>>>;

function releaseBarrier() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  // Non-final commits have no waiter; their caller still receives any release error.
  void promise.catch(() => undefined);
  return { promise, resolve, reject };
}

async function verifyCommittedInputs(
  tree: string,
  head: string,
  witnesses: { options: VerificationInputOptions; before: VerificationFingerprint }[],
): Promise<void> {
  for (const witness of witnesses) {
    if (witness.options.isolation === 'snapshot') {
      if (!witness.options.snapshotWitness) throw rejected('verification snapshot is unavailable');
      await verifySnapshotSubmission(tree, head, witness.options.snapshotWitness);
    }
    const current = await collectVerificationHandoffInputs(witness.options);
    if (compareVerificationFingerprints(witness.before, current).status !== 'fresh')
      throw rejected('verification handoff inputs changed or are unknown');
    if (witness.options.isolation !== 'snapshot') {
      const bound = await collectVerificationInputs(witness.options);
      const final = await collectVerificationInputs(witness.options);
      if (compareVerificationFingerprints(bound, final).status !== 'fresh')
        throw rejected('verification handoff submitted revision is unstable');
    }
  }
}

/** Ephemeral bridge, scoped to one actual commit while its exclusive input lease is held.
 * No receipt is rewritten and no authorization survives release or daemon restart.
 */
export class RunVerificationHandoff {
  private readonly dependencies: RunVerificationDependencies;
  private readonly active = new Map<
    RunState,
    { group: string; seq: number; prepared: Prepared; released: Promise<void> }
  >();

  constructor(dependencies: RunVerificationDependencies) {
    this.dependencies = dependencies;
  }

  prepare(state: RunState, event: Event): Prepared | undefined {
    const active = this.active.get(state);
    if (
      event.kind !== 'commit_succeeded' ||
      !active ||
      event.group !== active.group ||
      event.seq !== active.seq
    )
      return undefined;
    return active.prepared;
  }

  /** Final checks may be emitted by the atomic ack, but cannot acquire this lease yet. */
  released(state: RunState, group: string, seq: number): Promise<void> {
    const active = this.active.get(state);
    return active?.group === group && active.seq === seq ? active.released : Promise.resolve();
  }

  async commit(
    state: RunState,
    slug: string,
    seq: number | undefined,
    ref: string,
    work: () => Promise<void>,
    accept: (head?: string, submission?: UnitSubmission) => Promise<void>,
  ): Promise<void> {
    const group = findGroup(state, slug);
    const attempt = group?.attempts.at(-1);
    if (
      !group ||
      !attempt?.input.review?.verification ||
      attempt.input.review.role !== 'implementation' ||
      attempt.report?.verdict !== 'done' ||
      attempt.seq !== seq
    ) {
      await work();
      return accept();
    }
    const lease = await this.dependencies.inputs?.acquire(state, group, attempt);
    if (!lease) throw rejected('verification handoff input protection is unavailable');
    const release = releaseBarrier();
    try {
      const event = { kind: 'commit_succeeded' as const, group: slug, seq: attempt.seq };
      const prepared = await prepareVerificationReport(this.dependencies, state, event, lease);
      const problem = validateCycleReport(group, attempt, attempt.report!, prepared?.context);
      if (!prepared || problem)
        throw rejected(problem ?? 'verification handoff facts are unavailable');
      const receipts = prepared.context.receipts.filter(
        (receipt) => receipt.id in prepared.context.current,
      );
      const witnesses = await Promise.all(
        receipts.map(async (receipt) => {
          const options = {
            ...lease.options(receipt),
            argv: receipt.argv,
            cwd: receipt.cwd,
            ...verificationInputRevisions(receipt),
          };
          const before = await collectVerificationHandoffInputs(options);
          const current = await collectVerificationInputs(options);
          if (
            compareVerificationFingerprints(prepared.context.current[receipt.id]!, current)
              .status !== 'fresh'
          )
            throw rejected('verification handoff inputs changed before commit');
          return { options, before };
        }),
      );
      const tree = worktreePath(state, group);
      const outputs = witnesses[0]?.options.provenIgnoredOutputs ?? [];
      const include = state.run.config.workspace.include;
      const before = await readVerificationHandoff(tree, outputs, include);
      await work();
      const after = await readVerificationHandoff(tree, outputs, include);
      await verifyVerificationHandoff(tree, 'HEAD', before, after);
      await verifyCommittedInputs(tree, after.head, witnesses);
      const submitted = await readVerificationHandoff(tree, outputs, include);
      if (submitted.head !== after.head)
        throw rejected('verification handoff submitted revision changed');
      await verifyVerificationHandoff(tree, 'HEAD', before, submitted);
      this.active.set(state, {
        group: slug,
        seq: attempt.seq,
        prepared,
        released: release.promise,
      });
      await accept(submitted.head, submitted);
    } finally {
      this.active.delete(state);
      try {
        await lease.release();
        release.resolve();
      } catch (error) {
        release.reject(error);
        throw error;
      }
    }
  }
}
