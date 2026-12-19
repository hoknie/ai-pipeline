import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type {
  VerificationExecutionPort,
  VerificationExecutionAdmission,
} from '../../feature/runs/ports/index.ts';
import type { VerificationInputsProvider } from '../../feature/runs/services/index.ts';
import { rejected } from '../../platform/errors/index.ts';
import { socketPath } from '../../platform/paths/index.ts';
import {
  captureSyntaxInputs,
  syntaxKey,
  syntaxDefinition,
  checkSyntaxPreparation,
} from './syntax-capture.ts';
import { SyntaxSlots } from './syntax-slots.ts';
import { syntaxComparisonInputs } from './syntax-inputs.ts';

/** A deliberately narrow production runtime. The sole untrusted input is bounded
 * .mjs text, parsed but never evaluated. It grants no general subprocess authority. */
export function syntaxVerification(stateDirectory: string): {
  execution: VerificationExecutionPort;
  inputs: VerificationInputsProvider;
} {
  const directory = join(stateDirectory, 'verification-syntax');
  const captures = new WeakMap<
    VerificationExecutionAdmission,
    Awaited<ReturnType<typeof captureSyntaxInputs>>
  >();
  let key: ReturnType<typeof syntaxKey> | undefined;
  const slots = new SyntaxSlots();
  const ownerDirectory = (id: string) =>
    join(directory, createHash('sha256').update(id).digest('hex'));
  const path = (id: string) => join(ownerDirectory(id), 'owner.json');
  const socket = (id: string) => socketPath(ownerDirectory(id));
  const gap =
    process.platform === 'win32' ||
    !process.allowedNodeEnvironmentFlags.has('--experimental-vm-modules')
      ? 'fixed module parser runtime is unavailable on this platform'
      : null;
  const execution: VerificationExecutionPort = {
    capabilityGap: () => gap,
    async supports(state, group, attempt, definition, control) {
      checkSyntaxPreparation(control);
      if (gap) throw rejected(`managed verification capability gap: ${gap}`);
      if (!syntaxDefinition(definition))
        throw rejected(
          'managed verification capability gap: only literal aip-module-syntax --parse <tracked .mjs> in cwd . is supported; node --check CLI evidence is unavailable',
        );
      const capture = await captureSyntaxInputs(
        (key ??= syntaxKey(directory)),
        state,
        group,
        attempt,
        definition,
        control,
      );
      const admission: VerificationExecutionAdmission = {
        options: capture.options,
        redaction: { secrets: [], redactionSafe: true },
        async release() {
          capture.source.fill(0);
          capture.source = Buffer.alloc(0);
          captures.delete(admission);
        },
      };
      captures.set(admission, capture);
      return admission;
    },
    async register(receipt, admission, control) {
      const capture = captures.get(admission);
      if (!capture) throw rejected('unknown or duplicate syntax admission');
      captures.delete(admission);
      return slots.register(receipt, capture, path(receipt.id), socket(receipt.id), control.signal);
    },
    reconcile: (receipt) => slots.reconcile(receipt, path(receipt.id), socket(receipt.id)),
    changed: (state) => slots.changed(state),
  };
  return {
    execution,
    inputs: syntaxComparisonInputs(() => (key ??= syntaxKey(directory))),
  };
}

export function templateGap(execution?: VerificationExecutionPort) {
  return execution
    ? execution.capabilityGap()
    : 'managed verification capability gap: the built-in syntax backend cannot run the mandatory npm run check final';
}
