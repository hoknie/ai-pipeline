import { post } from '../http.ts';
import type { TaskReference } from '../../lib/markdown/mentions/types.ts';

/** No persistent cache: a new resolution observes titles, permissions and item → run moves. */
export async function taskRefs(keys: string[]): Promise<TaskReference[]> {
  const unique = [...new Set(keys)];
  const batches: string[][] = [];
  for (let i = 0; i < unique.length; i += 100) batches.push(unique.slice(i, i + 100));
  const responses = await Promise.all(
    batches.map(async (batch) => {
      try {
        const result = await post<{ refs: TaskReference[] }>('/api/tasks/refs', { keys: batch });
        return result.refs.filter(
          (ref) =>
            batch.includes(ref.key) &&
            typeof ref.id === 'string' &&
            typeof ref.repository === 'string' &&
            typeof ref.title === 'string' &&
            (ref.ref === 'item' || ref.ref === 'run'),
        );
      } catch {
        // An old/unavailable server or revoked access leaves the authored text alone.
        return [];
      }
    }),
  );
  return responses.flat();
}
