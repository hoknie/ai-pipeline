import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import {
  registerQueueAdd,
  registerQueueFix,
  registerRepair,
  registerSplit,
} from './worker-extra.ts';
import { registerRunShow } from './worker-read.ts';
import { registerChecks } from './checks/tools.ts';
import { registerArtifact, registerReport, workerKit, type WorkerOptions } from './worker-tools.ts';

export type { WorkerOptions } from './worker-tools.ts';

export function createWorkerServer(options: WorkerOptions): McpServer {
  const kit = workerKit(options);
  registerReport(kit);
  registerArtifact(kit);
  registerRunShow(kit);
  registerChecks(kit);
  registerSplit(kit);
  registerQueueAdd(kit);
  registerQueueFix(kit);
  registerRepair(kit);
  return kit.server;
}
