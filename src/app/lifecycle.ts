import { DAY, parseTtl } from '../feature/identity/types/index.ts';
import type { Database } from '../platform/sqlite/index.ts';
import type { DaemonServices } from '../presentation/ipc/services.ts';

/** The start and the stop of the daemon, in the order the services need. */
export interface Lifecycle {
  start(): Promise<void>;
  stop(): Promise<void>;
}

export function createLifecycle(
  services: DaemonServices,
  database: Database,
  log: (message: string) => void,
): Lifecycle {
  const {
    network,
    runs,
    queue,
    tags,
    registry,
    observers,
    delivery,
    artifacts,
    attachments,
    stats,
    integrations,
    notifications,
  } = services;
  const auditPruner = createAuditPruner(services, log);
  const skillCachePruner = createSkillCachePruner(services, log);
  return {
    async start() {
      runs.engine.reconciling = true;
      // Synchronously, before the socket can process a request: the listening socket accepts a
      // probe before this method reaches its first `await`, and the first admission must see the
      // places of the plans of an earlier daemon.
      runs.probes.restore();
      network.start();
      // Operations on secrets a stop cut short are finished before anything can use a connection.
      await integrations.secrets.recover();
      await delivery.patches.sweep();
      await artifacts.sweep();
      const recovered = await runs.engine.serial(async () => runs.states.recover());
      // Physical owner reconciliation can finish receipts through engine.serial itself.
      // Keep it outside that queue and ahead of scheduling any recovered/new work.
      await runs.checks.recover();
      await runs.engine.serial(async () => {
        queue.store.load();
        // The mode of the settings may have changed while the daemon was stopped.
        queue.scope.sync();
        tags.load();
        registry.load();
        if (services.improvementsEnabled)
          await Promise.all(
            registry.entries().map((entry) => services.improvementAvailability(entry.path)),
          );
        await attachments.sweep({
          items: new Set(queue.store.all().flatMap((one) => one.items.map((item) => item.id))),
          hasRun: (id) => runs.states.lookup(id) !== undefined,
        });
        observers.load();
        // The history moves into the usage journal once, before the first new record.
        await stats.ledger.backfill();
        // A delivery cut off by the restart starts again.
        for (const { state, effects } of recovered) await runs.effects.perform(state, effects);
        await sweepFinishedConversations(runs);
        runs.engine.reconciling = false;
        await runs.engine.schedule();
        await queue.advance.resume();
        // Incidents from before the start, in finished runs too.
        await observers.observe(true);
        runs.engine.armWake();
      });
      // Probes the last daemon left unfinished continue from their stored plan.
      runs.probes.request();
      // Questions that waited while the daemon was off are sent; the bots start listening.
      await notifications.dispatcher.start();
      await notifications.channels.start();
      auditPruner.start();
      skillCachePruner.start();
      if (services.improvementsEnabled) {
        services.improvements.generation.recover();
        services.improvements.discovery.start();
      }
      warnAboutUsersWithoutRole(services, log);
    },
    async stop() {
      auditPruner.stop();
      skillCachePruner.stop();
      // Block new probe issuance while the discovery dispatcher aborts and drains.
      runs.engine.halt();
      await stopServices(services, database);
    },
  };
}

/** Independent owners must all receive shutdown even when one cannot confirm cleanup. */
async function stopServices(services: DaemonServices, database: Database): Promise<void> {
  const failures: unknown[] = [];
  for (const stop of [
    () => services.runs.requests.drain(),
    () => services.runs.checks.stop(),
    ...(services.improvementsEnabled ? [() => services.improvements.discovery.stop()] : []),
    () => services.notifications.channels.stop(),
    () => services.notifications.dispatcher.stop(),
    () => services.network.stop(),
    () => services.processes.stop(),
    () => services.runs.engine.drain(),
    () => database.close(),
  ]) {
    try {
      await stop();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, 'daemon cleanup failed');
}

/** A crash after persisting completion may leave homes of runs that no longer need recovery. */
async function sweepFinishedConversations(runs: DaemonServices['runs']): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = runs.states.page(100, cursor);
    for (const state of page.runs) await runs.effects.perform(state, []);
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
}

/** How often the audit journal is cleared of old entries. */
export const AUDIT_PRUNE_MS = DAY;

/** The retention used when the setting cannot be read. */
const DEFAULT_RETENTION_MS = 365 * DAY;

export interface AuditPruner {
  /** Deletes the entries older than `server.audit_retention`; returns how many. */
  prune(): number;
  start(): void;
  stop(): void;
}

/** Clears the journal once at the start and then every day; the server mode only. */
export function createAuditPruner(
  services: Pick<DaemonServices, 'audit' | 'config' | 'now'>,
  log: (message: string) => void,
  intervalMs = AUDIT_PRUNE_MS,
): AuditPruner {
  let timer: NodeJS.Timeout | null = null;
  const prune = (): number => {
    const settings = services.config.serverSettings();
    if (typeof settings === 'string' || !settings.enabled) return 0;
    const retention = parseTtl(settings.auditRetention) ?? DEFAULT_RETENTION_MS;
    try {
      return services.audit.prune(services.now() - retention);
    } catch (error) {
      log(`audit: cannot clear the journal: ${error instanceof Error ? error.message : error}`);
      return 0;
    }
  };
  return {
    prune,
    start() {
      prune();
      timer = setInterval(prune, intervalMs);
      timer.unref();
    },
    stop() {
      if (timer !== null) clearInterval(timer);
      timer = null;
    },
  };
}

/** How often the cache of the skills of the registries is cleared. */
export const SKILL_CACHE_PRUNE_MS = DAY;

/** Removes the cached skill versions nobody used for 30 days: at the start and then every day. */
export function createSkillCachePruner(
  services: Pick<DaemonServices, 'serviceRegistry'>,
  log: (message: string) => void,
  intervalMs = SKILL_CACHE_PRUNE_MS,
): { prune(): number; start(): void; stop(): void } {
  let timer: NodeJS.Timeout | null = null;
  const prune = (): number => {
    try {
      return services.serviceRegistry.skills.cache.prune();
    } catch (error) {
      log(
        `service-registry: cannot clear the skill cache: ${error instanceof Error ? error.message : error}`,
      );
      return 0;
    }
  };
  return {
    prune,
    start() {
      prune();
      timer = setInterval(prune, intervalMs);
      timer.unref();
    },
    stop() {
      if (timer !== null) clearInterval(timer);
      timer = null;
    },
  };
}

/** In server mode, says which users will be refused everything: no role and no `server.default_role`. */
export function warnAboutUsersWithoutRole(
  services: Pick<DaemonServices, 'access' | 'config'>,
  log: (message: string) => void,
): void {
  const settings = services.config.serverSettings();
  if (typeof settings === 'string' || !settings.enabled) return;
  const users = services.access.usersWithoutRole();
  if (users.length === 0) return;
  log(
    `access: ${users.length} active user(s) have no \`role\` and server.default_role is not set, so they are refused every action: ${users
      .map((user) => user.email)
      .join(', ')}`,
  );
}
