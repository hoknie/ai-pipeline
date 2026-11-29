import { createIntegrationsServices } from '../../feature/integrations/services/index.ts';
import { createNetworkServices } from '../../feature/network/services/index.ts';
import { probeProxy } from '../../feature/network/types/index.ts';
import { createReposServices } from '../../feature/repos/services/index.ts';
import { httpMcpTransport } from '../../feature/service-registry/clients/http-mcp/index.ts';
import { createServiceRegistryServices } from '../../feature/service-registry/services/index.ts';
import { createSwarmConfigServices } from '../../feature/swarm-config/services/index.ts';
import { createSwarmEditServices } from '../../feature/swarm-edit/services/index.ts';
import { createTagsServices } from '../../feature/tags/services/index.ts';
import { createSecretStore, installationId } from '../../platform/secrets/index.ts';
import type { ApplicationContext } from '../application.ts';
import { createAgents } from '../agents.ts';
import { builtInAdapters } from '../notifications/index.ts';

/** Configuration, agents, projects and registries below the run engine. */
export function createLower(context: ApplicationContext) {
  const { options, environment, database, now, ports } = context;
  const { agents, providers } = createAgents(environment);
  const { config } = createSwarmConfigServices({ environment });
  const { monitor: network } = createNetworkServices({
    config,
    now,
    changed: ports.network.port,
    environment,
  });
  const { registry, projects } = createReposServices({ database, now, publish: ports.repos.port });
  const { catalog: tags } = createTagsServices({
    database,
    registry,
    now,
    publish: ports.tags.port,
  });
  const { edits, shared } = createSwarmEditServices({
    config,
    registry,
    agents,
    changed: ports.config.port,
  });
  const serviceRegistry = createServiceRegistryServices({
    transport: httpMcpTransport,
    proxyFor: (url) => probeProxy(url, network.proxy(), environment),
    integrations: () => integrations,
    ...{ stateDirectory: options.stateDirectory, database, repositories: registry, projects, now },
  });
  const integrations = createIntegrationsServices({
    ...{ database, registry, now },
    ...options.integrations,
    store:
      options.integrations?.secretStore ??
      createSecretStore({ stateDirectory: options.stateDirectory, environment }),
    installation: () => installationId(options.stateDirectory),
    adapters: options.integrations?.adapters ?? [...builtInAdapters(), serviceRegistry.adapter],
    operations: ports.integrations.port,
    changes: ports.integrationChanges.port,
  });
  return {
    agents,
    providers,
    config,
    network,
    registry,
    projects,
    tags,
    edits,
    shared,
    integrations,
    serviceRegistry,
  };
}
