export const RUNTIMES = [
  'claude',
  'opencode',
  'agy',
  'codex',
  'kilo',
  'cline',
  'copilot',
  'pi',
] as const;

export type Runtime = (typeof RUNTIMES)[number];

/** CLIs that keep a conversation in their own private state: it outlives an attempt. */
export const CONVERSATION_RUNTIMES: readonly Runtime[] = [
  'codex',
  'kilo',
  'cline',
  'copilot',
  'pi',
];

export function keepsConversation(runtime: string): boolean {
  return (CONVERSATION_RUNTIMES as readonly string[]).includes(runtime);
}

/** Returns a diagnostic for an explicitly configured OpenCode model without modifying it. */
export function modelIdProblem(runtime: Runtime | string, model: string | null): string | null {
  if (runtime !== 'opencode' || model === null) return null;
  const separator = model.indexOf('/');
  if (separator <= 0 || separator === model.length - 1 || /\s/.test(model)) {
    return `OpenCode model "${model}" must use provider/model format, for example openai/gpt-6.1-sol`;
  }
  return null;
}

/** OpenCode names a variant only together with a model (`provider/model#variant`). */
export function variantProblem(
  runtime: Runtime | string,
  model: string | null,
  variant: string | undefined,
): string | null {
  if (runtime !== 'opencode' || !variant || model) return null;
  return 'needs a model: OpenCode takes a variant only as provider/model#variant';
}

export const REASONING_EFFORTS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;

export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export const PERMISSIONS = ['read', 'edit', 'full'] as const;

export type Permissions = (typeof PERMISSIONS)[number];

export const DEFAULT_TIMEOUT_SECONDS = 30 * 60;

export interface Defaults {
  runtime: Runtime;
  permissions: Permissions;
  timeoutSeconds: number;
  allowCommands: string[];
  /** Runtime tools added to the set that the permissions give. */
  tools: string[];
}

/** Where a specialist is defined: the global aip/ directory only, or the project one. */
export type SpecialistLevel = 'global' | 'project';

/** An MCP server started for one specialist, next to the `aip` server. */
export interface McpServer {
  /** The program to start; empty for a server that goes through a connection. */
  command: string;
  args: string[];
  env: Record<string, string>;
  /** The name of an integration connection (a service registry): then there is no `command`. */
  connection?: string;
}

/** The names of connections of integrations: the same pattern as `aip integration add`. */
export const CONNECTION_NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;

/** A server of the `mcp_servers` catalog; `allSpecialists` connects it to every specialist. */
export interface CatalogMcpServer extends McpServer {
  allSpecialists: boolean;
}

export interface Specialist {
  slug: string;
  name: string;
  model: string | null;
  /** OpenCode model options; absent in older snapshots and when left to the runtime. */
  variant?: string;
  reasoningEffort?: ReasoningEffort;
  /** Slug of the runtime chain; absent in older snapshots or when configured directly. */
  runtimeChain?: string | null;
  runtime: Runtime;
  permissions: Permissions;
  timeoutSeconds: number;
  allowCommands: string[];
  tools: string[];
  /** MCP servers of this specialist by name; absent when there are none. */
  mcp?: Record<string, McpServer>;
  /** Names of the catalog servers the specialist asks for; absent when there are none. */
  mcpServers?: string[];
  skills: string[];
  prompt: string | null;
  /** Limit of simultaneously running specialists with this slug; null means no limit. */
  max: number | null;
  /**
   * May add tasks to the queue of the repository of the run (tool `swarm_queue_add`). Absent in
   * snapshots of runs made before the field existed.
   */
  queue: boolean;
  /** Level of the definition; absent in snapshots of runs made before the field existed. */
  level: SpecialistLevel;
}

export function defaultDefaults(): Defaults {
  return {
    runtime: 'claude',
    permissions: 'edit',
    timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
    allowCommands: [],
    tools: [],
  };
}
