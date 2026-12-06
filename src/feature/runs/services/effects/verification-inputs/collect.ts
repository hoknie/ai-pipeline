import { createHmac } from 'node:crypto';
import { realpath } from 'node:fs/promises';

import { invalid } from '../../../../../platform/errors/index.ts';
import {
  verificationFileDigest,
  verificationInputBudget,
  type VerificationInputBudget,
} from '../../../../../platform/git/verification/bounded.ts';
import {
  readGitVerificationInputs,
  verificationCwd,
} from '../../../../../platform/git/verification/inputs.ts';
import type {
  VerificationFingerprint,
  VerificationFingerprintReason,
} from '../../../types/verification/fingerprint.ts';

export interface VerificationInputOptions {
  worktree: string;
  argv: readonly string[];
  cwd: string;
  /** Trusted catalogue approval forbids secret literals in argv/cwd. Never worker-supplied. */
  invocationApproved: boolean;
  /** Additional known secret values, checked in-memory and never returned or logged. */
  secretValues?: readonly string[];
  environment: Readonly<Record<string, string | null>>;
  configuration: Readonly<Record<string, string | null>>;
  checkCatalogRevision: string;
  planRevision: string;
  toolchain: { schemaVersion: 1; resolvedExecutable: string; version: string; digest: string };
  /** All external/ignored/environment/toolchain dependencies accounted for by trusted caller. */
  dependenciesComplete: boolean;
  externalInputs: Readonly<Record<string, string | null>>;
  /** Only ignored paths proven never to be read, including by dependency discovery. */
  provenIgnoredOutputs: readonly string[];
  /** Trusted proof covers collection AND execution/consumption, not merely endpoint reads. */
  isolation: VerificationFingerprint['isolation'];
  key: { version: string; bytes: Uint8Array } | null;
}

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

async function toolchainFacts(
  options: VerificationInputOptions,
  budget: VerificationInputBudget,
): Promise<unknown[]> {
  const toolchain = options.toolchain;
  if (toolchain.schemaVersion !== 1 || !toolchain.version || !toolchain.digest)
    throw new Error('Incomplete toolchain observation');
  const executable = await realpath(toolchain.resolvedExecutable);
  return [executable, await verificationFileDigest(executable, budget)];
}

/** Collects only: no runner, no persisted raw facts, no assumption of isolation from equal reads. */
export async function collectVerificationInputs(
  options: VerificationInputOptions,
): Promise<VerificationFingerprint> {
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
    const invocation = {
      argv: options.argv,
      cwd,
      environment: options.environment,
      configuration: options.configuration,
      checkCatalogRevision: options.checkCatalogRevision,
      planRevision: options.planRevision,
      toolchain: options.toolchain,
      externalInputs: options.externalInputs,
      provenIgnoredOutputs: [...options.provenIgnoredOutputs].sort(),
    };
    const budget = verificationInputBudget();
    const toolsBefore = await toolchainFacts(options, budget);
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
    const toolsAfter = await toolchainFacts(options, budget);
    const digest = authenticate(options.key.bytes, {
      invocation,
      facts: before.facts,
      tools: toolsBefore,
    });
    if (
      digest !==
      authenticate(options.key.bytes, { invocation, facts: after.facts, tools: toolsAfter })
    )
      reasons.push('inputs-unstable');
    if (before.unsupported || after.unsupported) reasons.push('unsupported-input');
    result.digest = digest;
    result.complete = reasons.length === 0;
  } catch {
    // Git/filesystem errors can contain raw paths, config values and file contents.
    reasons.push('inputs-unreadable');
  }
  return result;
}
