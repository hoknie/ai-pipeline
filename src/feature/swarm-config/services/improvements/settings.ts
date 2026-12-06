import type { ConfigPaths } from '../../types/levels.ts';
import type { ImprovementCandidateSkill } from '../../types/index.ts';
import type {
  ImprovementAvailability,
  ImprovementScope,
  ImprovementSettingsView,
  ImprovementPolicy,
} from '../../types/improvements/index.ts';
import { loadImprovementSettings } from './load.ts';
import { loadImprovementBaseline } from './baseline.ts';

/** Policy access shared by the configuration service; always rereads both sources. */
export abstract class ImprovementConfigService {
  abstract pathsOf(repository: string): ConfigPaths;
  /** Installed by the composition root; approved versions live in the daemon database. */
  approvedConfiguration?: (
    repository: string,
    source: ReturnType<typeof loadImprovementBaseline>,
    skills?: ImprovementCandidateSkill[],
  ) => ReturnType<typeof loadImprovementBaseline>;

  improvementBaseline(
    repository: string,
    skills?: ImprovementCandidateSkill[],
  ): ReturnType<typeof loadImprovementBaseline> {
    const source = loadImprovementBaseline(this.pathsOf(repository));
    return this.approvedConfiguration?.(repository, source, skills) ?? source;
  }

  improvementSettings(
    scope: ImprovementScope,
    availability?: ImprovementAvailability,
  ): ImprovementSettingsView {
    return loadImprovementSettings(
      this.pathsOf(scope.level === 'project' ? scope.repository : '.'),
      scope,
      availability,
    );
  }

  resolveImprovementPolicy(
    repository: string,
    pipeline?: string,
    availability?: ImprovementAvailability,
  ): ImprovementPolicy {
    return this.improvementSettings(
      { level: 'project', repository, ...(pipeline === undefined ? {} : { pipeline }) },
      availability,
    ).effective;
  }

  resolveImprovementDetectionPolicy(repository: string, pipeline: string): ImprovementPolicy {
    return loadImprovementSettings(
      this.pathsOf(repository),
      { level: 'project', repository, pipeline },
      undefined,
      'detection',
    ).effective;
  }
}
