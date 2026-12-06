import type { DaemonServices } from '../presentation/ipc/services.ts';
import type { Publisher } from '../presentation/ipc/publisher.ts';
import { improvementProbeHold } from './improvements/automation/probe-hold.ts';

import { integrationOperations } from './integration-operations.ts';
import type { Ports } from './wiring.ts';
import type { RunAttachmentsPort } from '../feature/runs/ports/index.ts';

function attachmentPort(services: DaemonServices): RunAttachmentsPort {
  return {
    materialize: (run) => services.attachments.materialize(run),
    read: async (run, id) =>
      (await services.attachments.content(run.id, id, run.attachments)).bytes,
  };
}

/** The queue's execution port and its separate read-only research admission policy. */
function queuePort(services: DaemonServices) {
  const { advance } = services.queue;
  return {
    runChanged: advance.runChanged.bind(advance),
    wakeMoments: advance.wakeMoments.bind(advance),
    resume: advance.resume.bind(advance),
    onLimitOf: advance.onLimitOf.bind(advance),
    automaticProbeHold: (
      repository: string,
      experimentId?: string,
      provider?: string | null,
      runId?: string,
      issuing?: readonly string[],
    ) => improvementProbeHold(services, repository, experimentId, provider, runId, issuing),
  };
}

function configPort(services: DaemonServices, publications: ReturnType<Publisher['ports']>) {
  return {
    configChanged: (repository: string) => {
      publications.config.configChanged(repository);
      publications.improvements.changed();
      services.observers.request();
      services.queue.scope.request();
      const { engine } = services.runs;
      void engine.serial(() => engine.schedule()).catch(() => undefined);
    },
  };
}

/** Sets every port against the arrows: the publisher, the queue, the observers and the diffs. */
export function wire(ports: Ports, services: DaemonServices, publisher: Publisher): void {
  ports.improvementRepository.set(services.improvements.repositoryMove);
  const publications = publisher.ports();
  ports.improvements.set(publications.improvements);
  ports.repos.set(publications.repos);
  ports.tags.set(publications.tags);
  // Settings of a runtime may have changed: observers look at the incidents again.
  ports.config.set(configPort(services, publications));
  ports.integrations.set(integrationOperations(services));
  // The channels follow the connections; the notifications follow the runs.
  ports.integrationChanges.set({
    connectionChanged: (id, change) => {
      // A registry that was just enabled is matched with the projects it serves, in the background.
      if (change === 'enabled') {
        void services.serviceRegistry.links.autoLinkServed(id).catch(() => undefined);
      }
      services.notifications.channels.connectionChanged(id, change);
    },
  });
  ports.notify.set(services.notifications.dispatcher);
  ports.stats.set(services.stats.ledger);
  ports.notifications.set(publications.notifications);
  ports.processes.set(publications.processes);
  // Every saved run reaches the clients first, then the usage journal.
  ports.runs.set({
    ...publications.runs,
    runSaved: (state) => {
      publications.runs.runSaved(state);
      void services.stats.ledger.capture(state);
    },
  });
  ports.queuePublish.set(publications.queue);
  ports.observers.set(publications.observers);
  ports.delivery.set(publications.delivery);
  ports.artifacts.set(publications.artifacts);
  // Agents held for the network start, and the clients hear about it, as soon as it changes.
  ports.network.set({
    changed: (state) => {
      publications.network.changed(state);
      const { engine } = services.runs;
      void engine.serial(() => engine.wake()).catch(() => undefined);
    },
  });
  // The server mode: a delivery commit is by the author of the run.
  ports.commits.set(services.delivery.commits);
  ports.push.set(services.delivery.push);
  ports.authors.set({
    byId: (id) => {
      const user = services.identity.users.byId(id);
      return user ? { name: user.name, email: user.email } : null;
    },
  });
  ports.checkpoints.set(services.artifacts);
  ports.verificationLogs.set(services.verificationLogs);
  ports.attachments.set(attachmentPort(services));
  // The MCP servers of a specialist that go through a connection of a service registry.
  ports.remoteMcp.set({
    resolve: (project, connection) => {
      const found = services.serviceRegistry.forwarder.resolve(project, connection);
      return found === 'ok' ? { ok: true } : { ok: false, reason: found };
    },
    attemptEnded: (token) => void services.serviceRegistry.forwarder.close(token),
  });
  // The skills of a registry for the specialists: chosen, cached and laid out by the registry feature.
  ports.registrySkills.set({
    pin: (project, references) => services.serviceRegistry.skills.pin(project, references),
    materialize: (project, pinned, directory) =>
      services.serviceRegistry.skills.materialize(project, pinned, directory),
  });
  ports.registryProject.set({
    projectFor: (project, servers) => services.serviceRegistry.links.projectFor(project, servers),
  });
  ports.queue.set(queuePort(services));
  ports.observe.set(services.observers);
  ports.repair.set(services.observers);
  ports.diff.set({
    savePatch: (state) => services.delivery.patches.save(state),
    refreshDiff: (state, slug) => services.delivery.diffs.refresh(state, slug),
  });
}
