import type { VerificationLogPage } from '../../../feature/runs/types/index.ts';
import { formatCheckPage } from '../../format/observations/managed.ts';
import { checkOutputParams, operatorParams } from '../../ipc/contract/index.ts';
import { attempt } from '../tools.ts';
import { withData, type HostKit } from '../host-kit.ts';
import { z } from 'zod';

export function registerOperatorTools(kit: HostKit): void {
  const { runId, ...page } = checkOutputParams.shape;
  kit.server.registerTool(
    'swarm_run_check_output',
    {
      title: 'Read saved check output',
      description:
        'Page a recorded receipt without executing anything. Offsets are bytes; use nextOffset until eof independently for stdout and stderr. Decode base64 for lossless concatenation.',
      inputSchema: z.strictObject({ run_id: runId, ...page }),
    },
    ({ run_id, ...params }) =>
      attempt(async () => {
        const result = (await kit.options.send('run_check_output', {
          runId: run_id,
          ...params,
        })) as VerificationLogPage;
        return withData(formatCheckPage(result), result);
      }),
  );
  kit.server.registerTool(
    'swarm_run_operator',
    {
      title: 'Send a revision-bound managed action',
      description:
        'Use the confirmed revision and available actions from swarm_run_observations with step. If stale, reread before deciding anew. Exact replay requires the same request key and payload; do not auto-answer human_only.',
      inputSchema: { request: operatorParams },
    },
    ({ request }) =>
      attempt(async () =>
        withData(
          'Operation confirmed. Read observations again for current state.',
          await kit.options.send('run_operator', request),
        ),
      ),
  );
}
