import type { TaskRefView } from '../../../../../../src/presentation/ipc/contract/index.ts';

export type TaskReference = TaskRefView;

export interface TaskMentionSupport {
  resolve: (keys: string[]) => Promise<TaskReference[]>;
  navigate: (target: TaskReference) => void;
}

export function taskReferenceHref(target: TaskReference): string {
  const enc = encodeURIComponent;
  return target.ref === 'run'
    ? `#runs/${enc(target.id)}`
    : `#queue/items/${enc(target.id)}?repository=${enc(target.repository)}&key=${enc(target.key)}`;
}
