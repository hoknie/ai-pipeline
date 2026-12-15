import type { ApplicationContext } from '../../application.ts';
import type { createLower } from '../../services/lower.ts';
import type { RunsServices } from '../../../feature/runs/services/index.ts';
import type { IdentityServices } from '../../../feature/identity/services/index.ts';
import type { AccessService } from '../../../feature/access/services/index.ts';
import type { DaemonServices } from '../../../presentation/ipc/services.ts';
import type { createImprovementAvailability } from '../availability.ts';
import { createImprovements } from '../create.ts';
import { improvementAdmission } from '../admission.ts';
import { improvementExecution } from '../generator.ts';
import { decisionEditor, installDecisionOverlays } from './editor.ts';
import { decisionComparison } from '../automation/decision-comparison.ts';
import { createDecisionAuthorization } from './authorization.ts';
import { createDecisionConfirmations } from '../../../feature/improvements/services/index.ts';
import { researchComparison } from '../research/comparison.ts';
import { improvementQuotas } from '../research/quotas.ts';

/** Assemble the decision ports alongside the existing automatic improvement execution. */
export function createApplicationImprovements(
  context: ApplicationContext,
  lower: ReturnType<typeof createLower>,
  runs: RunsServices,
  availability: ReturnType<typeof createImprovementAvailability>,
  identity: IdentityServices,
  access: AccessService,
  reserve: Parameters<typeof improvementAdmission>[0]['reserve'],
  current: () => DaemonServices['improvements'],
  enabled: boolean,
) {
  const admission = improvementAdmission({
    config: lower.config,
    runs,
    availability: availability.read,
    now: context.now,
    reserve,
    release: (id) => runs.probes.releaseUnstarted(id),
  });
  const contexts = createDecisionAuthorization({
    identity,
    access,
    now: context.now,
    sourceResource: (id) => {
      const run = runs.states.metadata(id);
      if (!run) return null;
      const catalog = lower.tags.of(run.repository);
      return {
        repository: run.repository,
        pipeline: run.pipeline,
        author: run.author,
        tags: run.tags.flatMap((id) => catalog.find((tag) => tag.id === id)?.name ?? []),
      };
    },
  });
  if (enabled) context.options.panel?.installDecisionAuthority?.(contexts.localPanelAuthority);
  const services = createImprovements(
    context.database,
    lower.config,
    context.now,
    availability.cached,
    availability.read,
    {
      ...(enabled
        ? improvementExecution(context, lower, runs, availability, current, admission)
        : {}),
      decisionEditor: decisionEditor(lower),
      decisionComparison: decisionComparison(runs),
      decisionAuthorization: contexts.authorization,
      publish: context.ports.improvements.port,
    },
    enabled,
  );
  // Accepted managed configuration remains effective for ordinary runs while the experiment is off.
  installDecisionOverlays(lower, (repository) => services.decisions?.active(repository) ?? []);
  if (enabled) services.decisions?.recover();
  return {
    improvements: { ...services, admission },
    improvementResearchComparison: researchComparison(runs),
    improvementQuotas: improvementQuotas(lower.config, services.agentBudget, runs, context.now),
    improvementDecisionContexts: {
      ...contexts,
      confirmations: createDecisionConfirmations(context.database),
    },
  };
}
