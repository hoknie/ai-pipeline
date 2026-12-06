import { join } from 'node:path';

import type { Database } from '../../../platform/sqlite/index.ts';
import type { RunsServices } from '../../runs/services/index.ts';
import type { ArtifactsPublishPort } from '../ports/index.ts';
import { ArtifactRepository, FileArtifactStorage } from '../repositories/index.ts';

import { ArtifactService } from './artifacts.ts';
import { VerificationLogStorage } from '../repositories/verification-log-storage.ts';
import { VerificationLogsService, type VerificationLogsDependencies } from './verification-logs.ts';

export interface ArtifactsServices {
  artifacts: ArtifactService;
  verificationLogs: VerificationLogsService;
}

export function createArtifactsServices(dependencies: {
  database: Database;
  /** The state directory: artifacts are kept in its `artifacts` folder. */
  stateDirectory: string;
  runs: RunsServices;
  now: () => number;
  publish: ArtifactsPublishPort;
  authorizeVerificationLog?: VerificationLogsDependencies['authorize'];
}): ArtifactsServices {
  const { database, stateDirectory, authorizeVerificationLog, ...rest } = dependencies;
  const verificationLogs = new VerificationLogsService({
    storage: new VerificationLogStorage(join(stateDirectory, 'verification-logs')),
    authorize: authorizeVerificationLog ?? (() => false),
  });
  return {
    verificationLogs,
    artifacts: new ArtifactService({
      ...rest,
      artifacts: new ArtifactRepository(database),
      storages: [new FileArtifactStorage(join(stateDirectory, 'artifacts'))],
      sweepVerificationLogs: () =>
        dependencies.runs.engine.serial(() =>
          verificationLogs.sweep(
            dependencies.runs.reads.persistedIds(),
            dependencies.runs.reads.persistedLogRefs(),
          ),
        ),
    }),
  };
}
