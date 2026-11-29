import { BoundedClaudeClient } from '../../feature/improvements/clients/index.ts';
import type { AgentsService } from '../../feature/agents/services/index.ts';
import type { ConfigService } from '../../feature/swarm-config/services/index.ts';
import type { HypothesisTarget } from '../../feature/improvements/types/index.ts';

/** Only the native pinned Claude route currently has a defensible bounded contract. */
export function improvementAnalyzer(config: ConfigService, agents: AgentsService) {
  return new BoundedClaudeClient((input) => {
    const loaded = config.load(input.repository);
    const settings = loaded.runtimes;
    const runtime = settings.claude;
    const environment = { ...agents.environment, ...runtime.env };
    if (
      !agents.isEnabled('claude', settings) ||
      runtime.args.length ||
      environment.ANTHROPIC_BASE_URL ||
      environment.ANTHROPIC_CUSTOM_HEADERS ||
      environment.CLAUDE_CODE_USE_BEDROCK ||
      environment.CLAUDE_CODE_USE_VERTEX ||
      environment.CLAUDE_CODE_USE_FOUNDRY
    )
      return null;
    // Only identifiers, never specialist prompts or config contents. Bound this
    // independent target catalog as well as the evidence payload.
    const targets: HypothesisTarget[] = [];
    const changes = config.resolveImprovementPolicy(input.repository, input.pipeline).changes;
    for (const step of loaded.pipelines.find((item) => item.id === input.pipeline)?.steps ?? []) {
      for (const changeKind of changes) {
        const target = {
          pipeline: input.pipeline,
          step: step.id,
          changeKind,
        };
        if (targets.length === 32 || Buffer.byteLength(JSON.stringify([...targets, target])) > 8192)
          break;
        targets.push(target);
      }
    }
    return { command: agents.commandFor('claude', settings), environment, targets };
  });
}
