import type { ImprovementListQuery } from '../../types/index.ts';

export function stateFilter(query: ImprovementListQuery) {
  const where = ['repository = ?'];
  const values: (string | number)[] = [query.repository];
  for (const [column, value] of [
    ['pipeline', query.pipeline],
    ['stage', query.stage],
    ['reason_code', query.reason],
  ] as const) {
    if (value !== undefined) {
      where.push(`${column} = ?`);
      values.push(value);
    }
  }
  if (query.updatedFrom !== undefined) {
    where.push("json_extract(state_json, '$.updatedAt') >= ?");
    values.push(query.updatedFrom);
  }
  if (query.updatedTo !== undefined) {
    where.push("json_extract(state_json, '$.updatedAt') < ?");
    values.push(query.updatedTo);
  }
  if (query.sourceRunId !== undefined) {
    where.push(`EXISTS (SELECT 1 FROM json_each(improvements.state_json, '$.entities') e,
      json_each(e.value, '$.sourceRootIds') r WHERE r.value = ?)`);
    values.push(query.sourceRunId);
  }
  return { clause: where.join(' AND '), values };
}
