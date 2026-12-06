import { invalid } from '../../../../../platform/errors/index.ts';
import type { VerificationExecutionPort } from '../../../ports/verification/execution.ts';
import type { VerificationInputsProvider } from '../context.ts';

export function guardedVerificationInputs(
  inputs: VerificationInputsProvider | undefined,
  busy: (id: string, group: string) => boolean,
): VerificationInputsProvider | undefined {
  return (
    inputs && {
      acquire: (state, group, attempt) => {
        if (busy(state.run.id, group.slug))
          throw invalid('runs.verification.busy', 'verification input protection is in use');
        return inputs.acquire(state, group, attempt);
      },
    }
  );
}

/** Both paths reserve synchronously before waiting on a physical lease or serial. */
export function guardVerificationReports(
  inputs: VerificationInputsProvider | undefined,
  execution: VerificationExecutionPort | undefined,
  busy: (id: string, group: string) => boolean,
): { inputs?: VerificationInputsProvider; execution?: VerificationExecutionPort } {
  // Keep the physical handle after failure: a preflight caller may discard its lease wrapper.
  const reports = new Map<string, { failed: boolean; release?: () => Promise<void> }>();
  const refuse = () => {
    throw invalid('runs.verification.busy', 'verification input protection is in use');
  };
  const cleanup = async (key: string) => {
    const held = reports.get(key);
    if (!held) return;
    if (!held.failed || !held.release) refuse();
    await held.release!();
  };
  return {
    inputs: inputs && {
      async acquire(state, group, attempt) {
        const key = `${state.run.id}/${group.slug}`;
        if (reports.has(key)) await cleanup(key);
        if (reports.has(key) || busy(state.run.id, group.slug)) refuse();
        const held: { failed: boolean; release?: () => Promise<void> } = { failed: false };
        reports.set(key, held);
        let acquired = false;
        try {
          const lease = await inputs.acquire(state, group, attempt);
          acquired = true;
          let releasing: Promise<void> | undefined;
          held.release = () => {
            if (reports.get(key) !== held) return Promise.resolve();
            return (releasing ??= Promise.resolve()
              .then(() => lease.release())
              .then(() => {
                reports.delete(key);
              })
              .catch((error: unknown) => {
                held.failed = true;
                throw error;
              })
              .finally(() => {
                releasing = undefined;
              }));
          };
          return {
            options: (receipt) => lease.options(receipt),
            release: held.release,
          };
        } finally {
          if (!acquired) reports.delete(key);
        }
      },
    },
    execution: execution && {
      capabilityGap: () => execution.capabilityGap(),
      changed: (state) => execution.changed?.(state),
      async supports(state, group, ...args) {
        const key = `${state.run.id}/${group.slug}`;
        if (reports.has(key)) await cleanup(key);
        if (reports.has(key)) refuse();
        return execution.supports(state, group, ...args);
      },
      register: (...args) => execution.register(...args),
      reconcile: (...args) => execution.reconcile(...args),
    },
  };
}
