import type { Route } from './route.ts';

export function queueRoute(parts: string[], params: URLSearchParams): Route {
  const repository = params.get('repository');
  const decode = (value: string | undefined) => {
    try {
      return value ? decodeURIComponent(value) : null;
    } catch {
      return null;
    }
  };
  const first = decode(parts[0]);
  const item = first === 'items' && repository ? decode(parts[1]) : null;
  return {
    view: 'queue',
    run: item ?? (first === 'new' ? 'new' : null),
    group: null,
    step: null,
    tab: null,
    ...(item ? { repository, mention: params.get('key') } : {}),
  };
}
