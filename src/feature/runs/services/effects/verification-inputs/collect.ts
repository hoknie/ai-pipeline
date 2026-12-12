import { createHmac } from 'node:crypto';
import { realpath } from 'node:fs/promises';

import { invalid } from '../../../../../platform/errors/index.ts';
import { verificationInputBudget } from '../../../../../platform/git/verification/bounded.ts';
import { verificationExecutableDigest } from '../../../../../platform/git/verification/toolchain.ts';
import {
  readGitVerificationInputs,
  verificationCwd,
} from '../../../../../platform/git/verification/inputs.ts';
import { verificationHandoffFacts } from '../../../../../platform/git/verification/handoff.ts';
import { matchesVerificationSnapshot } from '../../../../../platform/git/verification/snapshot.ts';
import type {
  VerificationFingerprint,
  VerificationFingerprintReason,
} from '../../../types/verification/fingerprint.ts';

import type { VerificationInputOptions } from '../../../types/verification/input-options.ts';
export type { VerificationInputOptions } from '../../../types/verification/input-options.ts';

/** Typed, length-framed fields; object keys are canonical, argv order is exact. */
function canonical(value: unknown): unknown {
  if (value === null) return ['null'];
  if (typeof value === 'string') return ['string', Buffer.byteLength(value), value];
  if (Array.isArray(value)) return ['array', value.length, value.map(canonical)];
  if (typeof value === 'object') {
    const entries = Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [canonical(k), canonical(v)]);
    return ['object', entries.length, entries];
  }
  if (typeof value === 'number' || typeof value === 'boolean') return [typeof value, value];
  throw new Error('Unsupported verification input value');
}

function authenticate(key: Uint8Array, value: unknown): string {
  return createHmac('sha256', key)
    .update('aip-verification-inputs-v1\0')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
}

function approveInvocation(options: VerificationInputOptions): void {
  const inputs = [...options.argv, options.cwd, options.worktree];
  if (
    !options.invocationApproved ||
    options.secretValues?.some((secret) => secret !== '' && inputs.some((v) => v.includes(secret)))
  )
    throw invalid('runs.verification.secret_invocation', 'Verification invocation is not approved');
}

async function approvedCwd(options: VerificationInputOptions): Promise<string | null> {
  let cwd: string;
  try {
    cwd = await verificationCwd(options.worktree, options.cwd);
  } catch {
    return null;
  }
  if (options.secretValues?.some((secret) => secret !== '' && cwd.includes(secret)))
    throw invalid('runs.verification.secret_invocation', 'Verification invocation is not approved');
  return cwd;
}

async function toolchainFacts(options: VerificationInputOptions): Promise<unknown[]> {
  const toolchain = options.toolchain;
  if (toolchain.schemaVersion !== 1 || !toolchain.version || !toolchain.digest)
    throw new Error('Incomplete toolchain observation');
  const executable = await realpath(toolchain.resolvedExecutable);
  return [executable, await verificationExecutableDigest(executable)];
}

function invocationFacts(options: VerificationInputOptions, cwd: string): unknown {
  return {
    argv: options.argv,
    cwd,
    environment: options.environment,
    configuration: options.configuration,
    checkCatalogRevision: options.checkCatalogRevision,
    planRevision: options.planRevision,
    ...(options.inputRev === undefined
      ? {}
      : {
          unitRevision: options.unitRevision,
          inputRev: options.inputRev,
        }),
    toolchain: options.toolchain,
    externalInputs: options.externalInputs,
    provenIgnoredOutputs: [...options.provenIgnoredOutputs].sort(),
    ...(options.isolation === 'snapshot'
      ? {
          snapshotWitness: options.snapshotWitness
            ? {
                id: options.snapshotWitness.id,
                submittedPaths: options.snapshotWitness.submittedPaths,
              }
            : null,
        }
      : {}),
  };
}

/** Collects only: no runner, no persisted raw facts, no assumption of isolation from equal reads. */
export async function collectVerificationInputs(
  options: VerificationInputOptions,
  checkPreparation?: () => void,
): Promise<VerificationFingerprint> {
  return collectInputs(options, false, checkPreparation);
}

/** Auxiliary witness used only across a lease-held daemon commit; NOT receipt freshness. */
export async function collectVerificationHandoffInputs(
  options: VerificationInputOptions,
): Promise<VerificationFingerprint> {
  return collectInputs(options, true);
}

async function collectInputs(
  options: VerificationInputOptions,
  handoff: boolean,
  checkPreparation?: () => void,
): Promise<VerificationFingerprint> {
  checkPreparation?.();
  approveInvocation(options);
  const reasons: VerificationFingerprintReason[] = [];
  const result: VerificationFingerprint = {
    schemaVersion: 1,
    keyVersion: options.key?.version ?? null,
    digest: null,
    complete: false,
    isolation: options.isolation,
    reasons,
  };
  if (!options.dependenciesComplete) reasons.push('dependencies-unknown');
  if (options.isolation === 'unknown') reasons.push('isolation-unproven');
  const cwd = await approvedCwd(options);
  if (cwd === null) {
    reasons.push('inputs-unreadable');
    return result;
  }
  if (!options.key || !options.key.version || options.key.bytes.byteLength < 32) {
    reasons.push('key-unavailable');
    return result;
  }
  try {
    const invocation = invocationFacts(options, cwd);
    const budget = verificationInputBudget();
    budget.check = checkPreparation;
    const toolsBefore = await toolchainFacts(options);
    const before = await readGitVerificationInputs(
      options.worktree,
      options.provenIgnoredOutputs,
      budget,
    );
    const after = await readGitVerificationInputs(
      options.worktree,
      options.provenIgnoredOutputs,
      budget,
    );
    const toolsAfter = await toolchainFacts(options);
    if (
      options.isolation === 'snapshot' &&
      (!matchesVerificationSnapshot(options.snapshotWitness, before, handoff) ||
        !matchesVerificationSnapshot(options.snapshotWitness, after, handoff))
    )
      reasons.push('snapshot-unproven');
    const digest = authenticate(options.key.bytes, {
      invocation,
      facts: handoff ? verificationHandoffFacts(before.facts) : before.facts,
      tools: toolsBefore,
    });
    if (
      digest !==
      authenticate(options.key.bytes, {
        invocation,
        facts: handoff ? verificationHandoffFacts(after.facts) : after.facts,
        tools: toolsAfter,
      })
    )
      reasons.push('inputs-unstable');
    if (before.unsupported || after.unsupported) reasons.push('unsupported-input');
    result.digest = digest;
    result.complete = reasons.length === 0;
  } catch {
    // Git/filesystem errors can contain raw paths, config values and file contents.
    reasons.push('inputs-unreadable');
  }
  checkPreparation?.();
  return result;
}
