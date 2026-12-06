import type { ImprovementMode, ImprovementScope } from '../types/index.ts';

export interface ImprovementPolicyPort {
  resolve(scope: ImprovementScope): {
    mode: ImprovementMode;
    revision: string;
    changes?: readonly ('additional_prompt' | 'skill_reference')[];
    unavailableReason?: string | { code: string };
  };
}
