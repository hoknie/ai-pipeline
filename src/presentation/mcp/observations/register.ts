import { z } from 'zod';
import type { ObservationsView } from '../../../feature/runs/types/index.ts';
import { formatObservations } from '../../format/observations/attempt.ts';
import { attempt } from '../tools.ts';
import { withData, type HostKit } from '../host-kit.ts';
import { registerOperatorTools } from './operator.ts';

export function registerObservations(kit: HostKit): void {
  kit.server.registerTool(
    'swarm_run_observations',
    {
      title: 'Read attempt observations',
      description:
        'Read bounded daemon observations. Unknown latency is not model time; activity is not progress. Does not execute commands.',
      inputSchema: {
        run_id: kit.runId,
        group: z.string().min(1),
        attempt: z.number().int().positive().optional(),
        step: z.string().min(1).max(200).optional(),
      },
    },
    (params) =>
      attempt(async () => {
        const view = (await kit.options.send('run_observations', {
          runId: params.run_id,
          group: params.group,
          ...(params.step === undefined ? {} : { step: params.step }),
          ...(params.attempt === undefined ? {} : { attempt: params.attempt }),
        })) as ObservationsView;
        return withData(formatObservations(view), view);
      }),
  );
  registerOperatorTools(kit);
}
