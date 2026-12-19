import { withWorkerChecks } from './worker-checks/launch.ts';
import { createAgyRuntime } from '../feature/agents/clients/agy/index.ts';
import { createClaudeRuntime } from '../feature/agents/clients/claude/index.ts';
import { createClineRuntime } from '../feature/agents/clients/cline/index.ts';
import { createCodexRuntime } from '../feature/agents/clients/codex/index.ts';
import { createCopilotRuntime } from '../feature/agents/clients/copilot/index.ts';
import { createPiRuntime } from '../feature/agents/clients/pi/index.ts';
import { createKiloRuntime } from '../feature/agents/clients/kilo/index.ts';
import { NamingClient } from '../feature/agents/clients/naming/index.ts';
import { createOpencodeRuntime } from '../feature/agents/clients/opencode/index.ts';
import { runCommand } from '../platform/process/index.ts';
import { createAgentsServices, type AgentsServices } from '../feature/agents/services/index.ts';

/** The services of `agents` with the adapters of both agent CLIs. */
export function createAgents(environment: NodeJS.ProcessEnv): AgentsServices {
  return createAgentsServices({
    environment,
    factories: {
      claude: withWorkerChecks(createClaudeRuntime),
      opencode: withWorkerChecks(createOpencodeRuntime),
      agy: withWorkerChecks(createAgyRuntime),
      codex: withWorkerChecks(createCodexRuntime),
      kilo: withWorkerChecks(createKiloRuntime),
      cline: withWorkerChecks(createClineRuntime),
      copilot: withWorkerChecks(createCopilotRuntime),
      pi: withWorkerChecks((executable, extra) => createPiRuntime(executable, extra, environment)),
    },
    naming: new NamingClient(),
    commands: runCommand,
  });
}
