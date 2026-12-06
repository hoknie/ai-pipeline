import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { RouteKit } from '../types.ts';
import { panel } from '../../errors.ts';

const COOKIE = 'aip_decision_session';
const sessions = new WeakMap<object, Map<string, number>>();
function cookieValue(header: string | undefined): string | undefined {
  return header
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
}
function store(kit: RouteKit) {
  let entries = sessions.get(kit);
  if (!entries) sessions.set(kit, (entries = new Map()));
  for (const [id, until] of entries) if (until <= Date.now()) entries.delete(id);
  return entries;
}

/** Issued only while serving the authenticated panel page, never by an IPC session-mint method. */
export function decisionBrowserCookie(kit: RouteKit, cookie: string | undefined): string {
  const entries = store(kit);
  let id = cookieValue(cookie);
  if (!id || !entries.has(id)) {
    if (entries.size >= 1000)
      throw panel('conflict', 'Too many active panel sessions; try again after expiry');
    id = randomBytes(32).toString('base64url');
  }
  entries.set(id, Date.now() + 3_600_000);
  return `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600`;
}

export function localBrowserSession(kit: RouteKit, incoming: IncomingMessage): string {
  const id = cookieValue(incoming.headers.cookie);
  if (
    !id ||
    !store(kit).has(id) ||
    !kit.options.decisionAuthority ||
    incoming.headers.origin !== `http://${incoming.headers.host}` ||
    incoming.headers.authorization ||
    incoming.headers['x-aip-token']
  ) {
    throw panel(
      'forbidden',
      'Open the local panel in your browser and confirm the displayed operation',
    );
  }
  return id;
}
