import type { Route } from './route.ts';

/** Keep malformed evidence addresses explicit so the screen can reject, not substitute, them. */
export function runEvidence(params: URLSearchParams) {
  const attempt = params.get('attempt');
  const receipt = params.get('receipt');
  const seq = Number(attempt);
  const valid =
    attempt !== null &&
    /^[1-9]\d*$/.test(attempt) &&
    Number.isSafeInteger(seq) &&
    params.getAll('attempt').length === 1 &&
    params.getAll('receipt').length <= 1;
  return {
    ...(attempt === null && receipt === null ? {} : { attempt: valid ? seq : null }),
    ...(receipt === null ? {} : { receipt }),
  };
}

export const hasRunEvidence = (route: Route): boolean =>
  route.attempt !== undefined || route.receipt !== undefined;

export function formatRunRoute(route: Route): string {
  if (!route.run) return '#runs';
  const parts = [route.run, route.group, route.group ? route.step : null].filter(
    (part): part is string => part !== null,
  );
  const query: string[] = [];
  if (route.group && route.tab && route.tab !== 'log')
    query.push(`tab=${encodeURIComponent(route.tab)}`);
  if (route.attempt !== undefined) query.push(`attempt=${route.attempt ?? ''}`);
  if (route.receipt !== undefined) query.push(`receipt=${encodeURIComponent(route.receipt)}`);
  return `#runs/${parts.map(encodeURIComponent).join('/')}${query.length ? `?${query.join('&')}` : ''}`;
}
