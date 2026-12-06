import { actorOf } from '../../feature/identity/types/index.ts';
import type { DaemonServices } from '../../presentation/ipc/services.ts';
import type { VerificationLogScope } from '../../feature/runs/types/index.ts';
import { findGroup } from '../../feature/runs/types/index.ts';
import { createArtifactsServices } from '../../feature/artifacts/services/index.ts';
import type { ApplicationContext } from '../application.ts';

type AuthorizationServices = Pick<
  DaemonServices,
  'identity' | 'access' | 'runs' | 'config' | 'tags'
>;

export function createProtectedArtifacts(
  context: ApplicationContext,
  runs: DaemonServices['runs'],
  authorization: Omit<AuthorizationServices, 'runs'>,
) {
  return createArtifactsServices({
    database: context.database,
    stateDirectory: context.options.stateDirectory,
    runs,
    now: context.now,
    publish: context.ports.artifacts.port,
    authorizeVerificationLog: authorizeVerificationLogs({ ...authorization, runs }),
  });
}

/** Re-resolves users, policy and worker tokens on every metadata/page call. */
export function authorizeVerificationLogs(services: AuthorizationServices) {
  return (subject: string, scope: VerificationLogScope): boolean => {
    try {
      const { runs, identity, access, config, tags } = services;
      const state = runs.states.lookup(scope.runId);
      const group = state && findGroup(state, scope.groupId);
      const attempt = group?.attempts.find((one) => one.seq === scope.attemptSeq);
      if (
        !state ||
        !group ||
        !attempt ||
        attempt.stepId !== scope.stepId ||
        attempt.generation !== scope.generation
      )
        return false;
      if (subject.startsWith('worker:')) {
        const key = runs.effects.attemptFor(subject.slice('worker:'.length));
        const reader = group.attempts.find((one) => one.seq === key?.seq);
        return (
          reader?.status === 'running' &&
          key?.run === scope.runId &&
          key.group === group.slug &&
          (key.seq === attempt.seq ||
            (state.run.continuationEnvelope?.version === 1 && key.seq > attempt.seq))
        );
      }
      if (subject === 'local') {
        const settings = config.serverSettings();
        return typeof settings !== 'string' && !settings.enabled;
      }
      if (subject === 'system') return true;
      if (!subject.startsWith('user:')) return false;
      const user = identity.users.byId(subject.slice('user:'.length));
      if (!user || user.disabled) return false;
      const actor = actorOf(user);
      return (
        access.can(actor, 'project.read', { repository: state.run.repository }) &&
        access.can(actor, 'run.read', {
          repository: state.run.repository,
          author: state.run.author,
          pipeline: state.run.pipeline,
          tags: state.run.tags.flatMap(
            (id) => tags.of(state.run.repository).find((tag) => tag.id === id)?.name ?? [],
          ),
        })
      );
    } catch {
      return false;
    }
  };
}
