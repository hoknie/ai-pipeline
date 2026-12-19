import { ApiError, withRepository } from './http.ts';
import { attachmentsApi, type AttachmentsApi } from './catalog/attachmentsApi.ts';
import { configApi, type ConfigApi } from './configApi.ts';
import { improvementsApi, type ImprovementsApi } from './catalog/improvementsApi.ts';
import { integrationsApi, type IntegrationsApi } from './integrations/integrationsApi.ts';
import { webhooksApi, type WebhooksApi } from './integrations/webhooksApi.ts';
import { queueApi, type QueueApi, type QueueSettingsPatch } from './queueApi.ts';
import { runActionsApi, type RunActionsApi } from './runActionsApi.ts';
import { runsApi, type RunsApi } from './runsApi.ts';
import { managedApi, type ManagedApi } from './runs/managedApi.ts';
import { statsApi, type StatsApi } from './statsApi.ts';
import { systemApi, type SystemApi } from './systemApi.ts';
import {
  observerHistory,
  type ObserverHistoryPage,
  type ObserverHistoryQuery,
} from './observerHistoryApi.ts';

export { ApiError, withRepository };
export type { QueueSettingsPatch };
export type { StatsQuery } from './statsApi.ts';
export type {
  DeliveryQuery,
  IntegrationsOverview,
  NewSubscription,
} from './integrations/integrationsApi.ts';

export type { NewWebhook } from './integrations/webhooksApi.ts';
export type { UploadedFile } from './catalog/attachmentsApi.ts';

export interface Api
  extends
    RunsApi,
    ManagedApi,
    RunActionsApi,
    QueueApi,
    SystemApi,
    ConfigApi,
    ImprovementsApi,
    StatsApi,
    IntegrationsApi,
    WebhooksApi,
    AttachmentsApi {
  observerHistory(query?: ObserverHistoryQuery): Promise<ObserverHistoryPage>;
  /**
   * The same API bound to a repository: queue, configuration and pipeline requests carry
   * `repository=<path>`. `null` is the repository `aip web` runs in.
   */
  forRepository(repository: string | null): Api;
  /** The repository this API is bound to; `null` is the repository `aip web` runs in. */
  repository?: string | null;
}

function bound(repository: string | null): Api {
  const api: Api = {
    forRepository: (next) => (next === repository ? api : bound(next)),
    repository,
    ...runsApi(),
    ...managedApi,
    ...runActionsApi(),
    ...queueApi((path) => withRepository(path, repository)),
    ...systemApi(),
    ...configApi(repository),
    ...improvementsApi(),
    ...statsApi(),
    ...integrationsApi((path) => withRepository(path, repository)),
    ...webhooksApi(),
    ...attachmentsApi(),
    observerHistory,
  };
  return api;
}

export const httpApi: Api = bound(null);
