import type { ImprovementMode, ImprovementScope } from '../types/index.ts';

export interface ImprovementPolicyPort {
  resolve(scope: ImprovementScope): {
    mode: ImprovementMode;
    revision: string;
    unavailableReason?: string | { code: string };
  };
}
