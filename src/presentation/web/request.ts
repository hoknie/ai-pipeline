import { isAbsolute } from 'node:path';

import { isProjectSlug } from '../../feature/repos/types/index.ts';
import type { IncomingMessage } from 'node:http';

import { panel } from './errors.ts';
import { readJson } from './http.ts';
import type { WebOptions } from './options.ts';

function transcriptQuery(search: URLSearchParams): { seq?: number; after?: number } {
  const query: { seq?: number; after?: number } = {};
  for (const [key, low] of [
    ['seq', 1],
    ['after', 0],
  ] as const) {
    const value = search.get(key);
    if (value === null) continue;
    const number = Number(value);
    if (!Number.isInteger(number) || number < low)
      throw panel('invalid', `${key} must be an integer from ${low}`);
    query[key] = number;
  }
  return query;
}

function historyQuery(search: URLSearchParams): object {
  const result: Record<string, unknown> = {};
  for (const key of ['repository', 'runtime', 'model', 'result', 'cursor']) {
    const value = search.get(key);
    if (value !== null) result[key] = value;
  }
  for (const key of ['from', 'to', 'limit']) {
    const value = search.get(key);
    if (value === null) continue;
    if (!/^(0|[1-9]\d*)$/.test(value))
      throw panel('invalid', `${key} must be a non-negative integer`);
    const number = Number(value);
    if (!Number.isSafeInteger(number)) throw panel('invalid', `${key} must be a safe integer`);
    result[key] = number;
  }
  if (
    result.limit !== undefined &&
    result.limit !== 20 &&
    result.limit !== 50 &&
    result.limit !== 100
  )
    throw panel('invalid', 'limit must be 20, 50 or 100');
  const from = result.from as number | undefined;
  const to = result.to as number | undefined;
  if (from !== undefined && to !== undefined && from >= to)
    throw panel('invalid', 'from must be less than to');
  return result;
}

/** `user`, `repository`, `action`, `since` (`<n>m`, `<n>h`, `<n>d`) and `limit` of `/api/audit`. */
function auditQuery(search: URLSearchParams): object {
  const text = (name: string): string | undefined => {
    const value = search.get(name);
    return value === null || value === '' ? undefined : value;
  };
  const since = text('since');
  if (since !== undefined && !/^[1-9]\d*[mhd]$/.test(since))
    throw panel('invalid', 'since must be <n>m, <n>h or <n>d');
  return {
    ...(text('user') ? { user: text('user') } : {}),
    ...(text('repository') ? { repository: text('repository') } : {}),
    ...(text('action') ? { action: text('action') } : {}),
    ...(since ? { since } : {}),
    ...(search.has('limit') ? { limit: boundedInteger(search, 'limit', 200, 1000) } : {}),
  };
}

/** The `author` of a list or a report: a user id or `me`; the daemon refuses it in the local mode. */
function authorQuery(search: URLSearchParams): { author?: string } {
  const author = search.get('author');
  if (author === null || author === '') return {};
  if (author.length > 128) throw panel('invalid', 'author is too long');
  return { author };
}

/** `since`, `until`, `repository`, `bucket` and `author` of `/api/stats`; the moments are whole milliseconds. */
function statsQuery(search: URLSearchParams): {
  since?: number;
  until?: number;
  repository?: string;
  bucket?: 'auto' | '6h' | 'day' | 'week';
  author?: string;
} {
  const result: {
    since?: number;
    until?: number;
    repository?: string;
    bucket?: 'auto' | '6h' | 'day' | 'week';
    author?: string;
  } = {
    ...authorQuery(search),
  };
  for (const key of ['since', 'until'] as const) {
    const value = search.get(key);
    if (value === null) continue;
    if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value)))
      throw panel('invalid', `${key} must be a non-negative integer (ms)`);
    result[key] = Number(value);
  }
  if (result.since !== undefined && result.until !== undefined && result.since >= result.until)
    throw panel('invalid', 'since must be less than until');
  const repository = search.get('repository');
  if (repository !== null && repository !== '') {
    if (!isAbsolute(repository) && !isProjectSlug(repository))
      throw panel('invalid', 'repository must be an absolute path or a project slug');
    result.repository = repository;
  }
  const bucket = search.get('bucket');
  if (bucket !== null && bucket !== '') {
    if (bucket !== 'auto' && bucket !== '6h' && bucket !== 'day' && bucket !== 'week')
      throw panel('invalid', 'bucket must be auto, 6h, day or week');
    result.bucket = bucket;
  }
  return result;
}

function deleteQuery(search: URLSearchParams): object {
  const revision = search.get('revision');
  const level = search.get('level');
  if (level !== null && level !== 'project' && level !== 'global') {
    throw panel('invalid', 'level must be project or global');
  }
  return { ...(revision ? { revision } : {}), ...(level ? { level } : {}) };
}

function boundedInteger(search: URLSearchParams, name: string, fallback: number, max: number) {
  const value = Number(search.get(name) ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw panel('invalid', `${name} must be an integer from 1 to ${max}`);
  return value;
}

/** The body a handler gets: the JSON body of a write, the validated query of a read. */
export async function requestBody(incoming: IncomingMessage, url: URL): Promise<unknown> {
  const verb = incoming.method ?? 'GET';
  const { pathname, searchParams } = url;
  if (verb === 'POST' || verb === 'PUT') return readJson(incoming);
  if (pathname === '/api/stats' && (verb === 'GET' || verb === 'DELETE'))
    return statsQuery(searchParams);
  if (verb === 'DELETE') return deleteQuery(searchParams);
  if (/\/groups\/[^/]+$/.test(pathname))
    return { tail: boundedInteger(searchParams, 'tail', 40, 500) };
  if (pathname === '/api/finished-runs') {
    const limit = boundedInteger(searchParams, 'limit', 15, 100);
    const before = searchParams.get('before');
    const repository = searchParams.get('repository');
    if (repository && !isAbsolute(repository))
      throw panel('invalid', 'repository must be an absolute path');
    return {
      limit,
      ...(before ? { before } : {}),
      ...(repository ? { repository } : {}),
      ...authorQuery(searchParams),
    };
  }
  if (pathname === '/api/runs' || pathname === '/api/queue') return authorQuery(searchParams);
  if (pathname === '/api/audit') return auditQuery(searchParams);
  if (pathname === '/api/observers/history') return historyQuery(searchParams);
  if (pathname.endsWith('/transcript')) return transcriptQuery(searchParams);
  if (pathname.endsWith('/diff')) {
    const path = searchParams.get('path');
    if (path === null || path === '') throw panel('invalid', 'path is required');
    return { path };
  }
  return {};
}

/** Runs and processes belong to the daemon, not to a repository: they work without one. */
function repositoryFree(pathname: string, search: URLSearchParams): boolean {
  // A returned run belongs to its own repository unless the request names one.
  const own =
    (pathname === '/api/queue/return' || pathname === '/api/queue/dismiss') &&
    !search.get('repository');
  return (
    pathname.startsWith('/api/runs') ||
    pathname === '/api/finished-runs' ||
    pathname === '/api/queue/projects' ||
    pathname === '/api/tasks/refs' ||
    pathname.startsWith('/api/processes') ||
    pathname.startsWith('/api/specialist-tags') ||
    pathname === '/api/observers' ||
    pathname === '/api/observers/history' ||
    pathname === '/api/improvements/settings' ||
    // Decision bodies carry their validated scope; pending reads resolve it from the binding.
    pathname.startsWith('/api/improvements/decisions/') ||
    pathname === '/api/stats' ||
    pathname === '/api/audit' ||
    pathname === '/api/access/me' ||
    own
  );
}

/** The repository of a request: `?repository=` (absolute path) or the one of the panel. */
export async function requestRepository(
  url: URL,
  options: Pick<WebOptions, 'repository' | 'defaultRepository'>,
): Promise<string> {
  if (repositoryFree(url.pathname, url.searchParams)) return '';
  const chosen = url.searchParams.get('repository');
  if (chosen === null || chosen === '') {
    if (options.repository !== undefined) return options.repository;
    const found = (await options.defaultRepository?.()) ?? null;
    if (found === null) {
      throw panel('conflict', 'no repository yet: add or enable one in the panel');
    }
    return found;
  }
  if (!isAbsolute(chosen) && !isProjectSlug(chosen)) {
    throw panel('invalid', 'repository must be an absolute path or a project slug');
  }
  return chosen;
}
