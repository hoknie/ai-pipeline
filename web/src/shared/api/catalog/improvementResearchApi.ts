import type {
  ImprovementListParams,
  ImprovementListView,
  ImprovementDetailView,
} from '../../../../../src/presentation/ipc/contract/index.ts';
import { call, json } from '../http.ts';

export interface ImprovementResearchApi {
  improvementList(params: ImprovementListParams): Promise<ImprovementListView>;
  improvementShow(repository: string, id: string): Promise<ImprovementDetailView>;
  improvementPause(
    repository: string,
    id: string,
    expectedRevision: number,
  ): Promise<ImprovementDetailView>;
  improvementCancel(
    repository: string,
    id: string,
    expectedRevision?: number,
  ): Promise<ImprovementDetailView>;
}
const query = (params: object) =>
  new URLSearchParams(
    Object.entries(params)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  );

export function improvementResearchApi(): ImprovementResearchApi {
  const show = (repository: string, id: string): Promise<ImprovementDetailView> =>
    call(`/api/improvements/research/detail?${query({ repository, id })}`);
  return {
    improvementList: (params) => call(`/api/improvements/research?${query(params)}`),
    improvementShow: show,
    improvementPause: async (repository, id, expectedRevision) => {
      const params = { repository, id, expectedRevision };
      await call('/api/improvements/research/pause', json('POST', params));
      return show(repository, id);
    },
    improvementCancel: async (repository, id, expectedRevision) => {
      const params = { repository, id, expectedRevision };
      await call('/api/improvements/research/cancel', json('POST', params));
      return show(repository, id);
    },
  };
}
