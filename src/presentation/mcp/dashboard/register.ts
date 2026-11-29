import { formatQueue, formatRunList } from '../../format/index.ts';
import { repositoryArgument } from '../../ipc/client/index.ts';
import type { GlobalQueueView, QueueView, RunView } from '../../ipc/contract/index.ts';
import type { HostKit } from '../host-kit.ts';
import { dashboardHtml } from './html.ts';
import { DASHBOARD_URI } from './meta.ts';
import { failure } from '../tools.ts';

export function registerDashboard(kit: HostKit): void {
  const { server, options } = kit;
  server.registerResource(
    'aip-dashboard',
    DASHBOARD_URI,
    { title: 'AIP control panel', mimeType: 'text/html;profile=mcp-app' },
    async () => ({
      contents: [
        {
          uri: DASHBOARD_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: dashboardHtml,
          _meta: {
            ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
            'openai/widgetDescription': 'AIP runs, task queue and controls.',
            'openai/widgetPrefersBorder': true,
            'openai/widgetCSP': { connect_domains: [], resource_domains: [] },
          },
        },
      ],
    }),
  );
  server.registerTool(
    'swarm_dashboard',
    {
      title: 'AIP control panel',
      description:
        'Open an interactive AIP panel with recent runs, group details and queue controls. Reading the panel does not start or change tasks.',
      inputSchema: { repo: kit.repo },
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: {
        ui: { resourceUri: DASHBOARD_URI, visibility: ['model', 'app'] },
        'openai/outputTemplate': DASHBOARD_URI,
        'openai/widgetAccessible': true,
      },
    },
    async ({ repo }) => {
      try {
        const repository = repo === undefined ? options.cwd : repositoryArgument(repo, options.cwd);
        const [runs, queue] = await Promise.all([
          options.send('status', {}) as Promise<RunView[]>,
          options.send('queue', { repository }) as Promise<QueueView | GlobalQueueView>,
        ]);
        const visible =
          queue.scope === 'global'
            ? runs
            : runs.filter((run) => run.repository === queue.repository);
        const data = {
          kind: 'aip-dashboard',
          repo: repository,
          runs: visible,
          queue,
          updatedAt: kit.now(),
        };
        return {
          content: [
            { type: 'text' as const, text: `${formatRunList(visible)}\n\n${formatQueue(queue)}` },
          ],
          structuredContent: data,
        };
      } catch (error) {
        return failure(error);
      }
    },
  );
}
