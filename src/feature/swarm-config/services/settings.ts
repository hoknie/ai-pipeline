import { homedir } from 'node:os';
import { ImprovementConfigService } from './improvements/settings.ts';

import { rejected } from '../../../platform/errors/index.ts';

import {
  ConfigLoadError,
  pipelineNameOf,
  providerName,
  variantNameOf,
  type ConfigPaths,
  type LoadedConfig,
  type AttachmentSettings,
  type DeliveryMode,
  type NetworkSettings,
  type ResolvedConfig,
  type RuntimeSettings,
  type QueueSettings,
  type ServerSettings,
  type StatsSettings,
} from '../types/index.ts';

import { configPaths } from './discover.ts';
import { serverModeProblem } from './validate-settings.ts';
import {
  loadAttachmentSettings,
  captureConfigSources,
  loadGlobalConfigSources,
  loadNetworkSettings,
  loadRuntimeSettings,
  loadQueueSettings,
  loadServerSettings,
  loadStatsSettings,
} from './load.ts';

/** What the queue view shows from the configuration of a repository; nulls when it does not load. */
export interface DeliverySettings {
  auto: boolean | null;
  mode: DeliveryMode | null;
  names: (id: string) => string;
  /** Name of a variant of a pipeline; the id without such a variant. */
  variantNames: (pipeline: string, variant: string) => string;
  /** The human name of a provider; null without a name. */
  providerNames: (slug: string) => string | null;
}

/** The configuration files of the repositories, read from disk on every call. */
export class ConfigService extends ImprovementConfigService {
  private readonly environment: NodeJS.ProcessEnv;

  constructor(dependencies: { environment: NodeJS.ProcessEnv }) {
    super();
    this.environment = dependencies.environment;
  }

  /** The home directory of the user, as the environment of the daemon says. */
  home(): string {
    return this.environment.HOME || homedir();
  }

  pathsOf(repository: string): ConfigPaths {
    return configPaths(repository, this.environment.XDG_CONFIG_HOME, this.environment.HOME);
  }

  /** The merged configuration of the repository; throws `ConfigLoadError`. */
  load(repository: string): ResolvedConfig {
    return this.loadSources(repository).config;
  }

  /** The merged configuration with the files it was read from; throws `ConfigLoadError`. */
  loadSources(repository: string, registryOnly = false): LoadedConfig {
    const { loaded, baseline } = captureConfigSources(this.pathsOf(repository), registryOnly);
    return this.approvedConfiguration && !registryOnly
      ? { ...loaded, config: this.approvedConfiguration(repository, baseline).config }
      : loaded;
  }

  /** The shared level alone, without the files of the repository; throws `ConfigLoadError`. */
  loadGlobalSources(repository: string, registryOnly = false): LoadedConfig {
    return loadGlobalConfigSources(this.pathsOf(repository), registryOnly);
  }

  /** `delivery.auto`, `delivery.mode` and pipeline names of the repository now. */
  delivery(repository: string): DeliverySettings {
    try {
      const config = this.load(repository);
      return {
        auto: config.delivery.auto,
        mode: config.delivery.mode,
        names: (id) => pipelineNameOf(config, id),
        variantNames: (pipeline, variant) => variantNameOf(config, pipeline, variant),
        providerNames: (slug) => providerName(config, slug),
      };
    } catch (error) {
      if (error instanceof ConfigLoadError)
        return {
          auto: null,
          mode: null,
          names: (id) => id,
          variantNames: (_pipeline, variant) => variant,
          providerNames: () => null,
        };
      throw error;
    }
  }

  /** Current `runtimes` of the shared settings.yaml, or the text of the error in it. */
  runtimeSettings(repository: string): RuntimeSettings | string {
    try {
      return loadRuntimeSettings(this.pathsOf(repository));
    } catch (error) {
      if (!(error instanceof ConfigLoadError)) throw error;
      return `invalid swarm.runtimes: ${error.message}`;
    }
  }

  /** Current `network` of the shared settings.yaml, or the text of the error in it. */
  networkSettings(): NetworkSettings | string {
    try {
      return loadNetworkSettings(this.pathsOf('.'));
    } catch (error) {
      if (!(error instanceof ConfigLoadError)) throw error;
      return `invalid swarm.network: ${error.message}`;
    }
  }

  /** Current attachment storage from the shared settings.yaml, or the text of its error. */
  attachmentSettings(): AttachmentSettings | string {
    try {
      return loadAttachmentSettings(this.pathsOf('.'));
    } catch (error) {
      if (!(error instanceof ConfigLoadError)) throw error;
      return `invalid swarm.attachments: ${error.message}`;
    }
  }

  /** Current `stats` of the shared settings.yaml, or the text of the error in it. */
  statsSettings(): StatsSettings | string {
    try {
      return loadStatsSettings(this.pathsOf('.'));
    } catch (error) {
      if (!(error instanceof ConfigLoadError)) throw error;
      return `invalid swarm.stats: ${error.message}`;
    }
  }

  /** Current `server` of the shared settings.yaml, or the text of the error in it. */
  serverSettings(): ServerSettings | string {
    try {
      return loadServerSettings(this.pathsOf('.'));
    } catch (error) {
      if (!(error instanceof ConfigLoadError)) throw error;
      return `invalid swarm.server: ${error.message}`;
    }
  }

  /** Current `queue` of the shared settings.yaml, or the text of the error in it. */
  queueSettings(): QueueSettings | string {
    try {
      return loadQueueSettings(this.pathsOf('.'));
    } catch (error) {
      if (!(error instanceof ConfigLoadError)) throw error;
      return `invalid swarm.queue: ${error.message}`;
    }
  }
}

/** Whether the daemon works in the server mode; `false` when its settings do not load. */
export function serverModeOn(config: Pick<ConfigService, 'serverSettings'>): boolean {
  const settings = config.serverSettings();
  return typeof settings !== 'string' && settings.enabled;
}

/** In the server mode a task or a delivery in `worktree` or `commit` is refused: only a branch is delivered. */
export function requireDeliveryMode(
  config: Pick<ConfigService, 'serverSettings'>,
  mode: string | null | undefined,
): void {
  if (mode === null || mode === undefined || mode === 'branch' || !serverModeOn(config)) return;
  throw rejected(serverModeProblem(mode));
}
