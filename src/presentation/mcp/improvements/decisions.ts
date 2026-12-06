import { z } from 'zod';
import {
  improvementDecisionPreviewSchema,
  improvementDecisionHistorySchema,
  improvementDecisionRequestSchema,
} from '../../ipc/contract/index.ts';
import type { HostKit } from '../host-kit.ts';
import { attempt } from '../tools.ts';

/** No confirmation tool is registered: agent and repair credentials cannot give human consent. */
export function registerImprovementDecisions({ server, options }: HostKit): void {
  server.registerTool(
    'swarm_improvement_decision_preview',
    {
      description: 'Read the exact scope, diff and evidence of a proposal. Does not approve it.',
      inputSchema: z.strictObject({ params: improvementDecisionPreviewSchema }),
    },
    ({ params }) =>
      attempt(async () =>
        JSON.stringify(await options.send('improvement_decision_preview', params), null, 2),
      ),
  );
  server.registerTool(
    'swarm_improvement_decision_history',
    {
      description: 'Read durable decision receipts. Does not repeat an application.',
      inputSchema: z.strictObject({ params: improvementDecisionHistorySchema }),
    },
    ({ params }) =>
      attempt(async () =>
        JSON.stringify(await options.send('improvement_decision_history', params), null, 2),
      ),
  );
  server.registerTool(
    'swarm_improvement_decision_request',
    {
      description:
        'Request accept, reject, rollback or reset. Returns a panel confirmation path, never human approval. Open that path in the signed-in panel and inspect the exact diff.',
      inputSchema: z.strictObject({ params: improvementDecisionRequestSchema }),
    },
    ({ params }) =>
      attempt(async () =>
        JSON.stringify(await options.send('improvement_decision_request', params), null, 2),
      ),
  );
}
