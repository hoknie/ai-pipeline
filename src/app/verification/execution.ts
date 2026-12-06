import type { VerificationExecutionPort } from '../../feature/runs/ports/index.ts';
import { rejected } from '../../platform/errors/index.ts';

/** Native process groups are not containment: setsid descendants escape them, and
 * a daemon mutex does not freeze files against an agent CLI. Do not silently opt in. */
export function unavailableVerificationExecution(): VerificationExecutionPort {
  const gap =
    'no supervisor with descendant containment and equivalent immutable inputs is installed';
  return {
    capabilityGap: () => gap,
    supports: async () => {
      throw rejected(`managed verification capability gap: ${gap}`);
    },
    register: async () => {
      throw rejected(`managed verification capability gap: ${gap}`);
    },
    reconcile: async () => {
      throw rejected(`managed verification recovery capability gap: ${gap}`);
    },
  };
}
