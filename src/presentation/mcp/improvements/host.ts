import {
  improvementSettingsGetSchema,
  improvementSettingsSetSchema,
  improvementListSchema,
  improvementShowSchema,
} from '../../ipc/contract/index.ts';
import { type HostKit } from '../host-kit.ts';
import { attempt } from '../tools.ts';
import { registerImprovementDecisions } from './decisions.ts';

/** Only the host registers these tools. Worker and repair surfaces stay unchanged. */
export function registerImprovements(kit: HostKit): void {
  const { server, options } = kit;
  registerImprovementDecisions(kit);
  server.registerTool(
    'swarm_improvement_settings_get',
    {
      description: 'Read one improvement policy source and its effective policy. No effects.',
      inputSchema: z.strictObject({ params: improvementSettingsGetSchema }),
    },
    ({ params }) =>
      attempt(async () =>
        JSON.stringify(await options.send('improvement_settings_get', params), null, 2),
      ),
  );
  server.registerTool(
    'swarm_improvement_settings_set',
    {
      description:
        'Update one improvement policy source at expectedRevision; conflict writes nothing.',
      inputSchema: z.strictObject({ params: improvementSettingsSetSchema }),
    },
    ({ params }) =>
      attempt(async () =>
        JSON.stringify(await options.send('improvement_settings_set', params), null, 2),
      ),
  );
  server.registerTool(
    'swarm_improvement_list',
    {
      description: 'Read a bounded page of improvements in one project. Never starts work.',
      inputSchema: z.strictObject({ params: improvementListSchema }),
    },
    ({ params }) =>
      attempt(async () => JSON.stringify(await options.send('improvement_list', params), null, 2)),
  );
  server.registerTool(
    'swarm_improvement_show',
    {
      description: 'Read saved improvement state and history in one project. No state transitions.',
      inputSchema: z.strictObject({ params: improvementShowSchema }),
    },
    ({ params }) =>
      attempt(async () => JSON.stringify(await options.send('improvement_show', params), null, 2)),
  );
}
import { z } from 'zod';
