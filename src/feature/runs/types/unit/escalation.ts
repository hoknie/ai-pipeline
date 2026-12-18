import { rejected } from '../../../../platform/errors/index.ts';
import {
  findPipeline,
  findSpecialist,
  groupPipeline,
  stepSpecialist,
  type ResolvedConfig,
  type Specialist,
} from '../../../swarm-config/types/index.ts';

interface Limits {
  v: 1;
  maxPerUnit: number;
  maxPerStep: number;
  returnPolicy: 'after_repair';
}

export type UnitEscalationInput = Limits &
  ({ candidates: string[] } | { useReviewSpecialist: true });

export interface FrozenUnitEscalation extends Limits {
  stepId: string;
  candidates: Specialist[];
  ceiling: Specialist;
  chains: ResolvedConfig['chains'];
  /** Missing only in pre-authorization-matrix snapshots; they cannot prove a route. */
  availability?: Pick<ResolvedConfig, 'providers' | 'runtimes'>;
}

function limits(value: Limits): Limits {
  if (value?.v !== 1) throw rejected('unitEscalation.v must be 1');
  for (const key of ['maxPerUnit', 'maxPerStep'] as const)
    if (!Number.isSafeInteger(value[key]) || value[key] < 0)
      throw rejected(`unitEscalation.${key} must be a finite nonnegative integer`);
  if (value.returnPolicy !== 'after_repair')
    throw rejected('unitEscalation.returnPolicy must be after_repair');
  return {
    v: 1,
    maxPerUnit: value.maxPerUnit,
    maxPerStep: value.maxPerStep,
    returnPolicy: 'after_repair',
  };
}

export function captureUnitEscalation(
  value: UnitEscalationInput | undefined,
  config: ResolvedConfig,
  pipelineId: string,
  stepId: string | undefined,
  enforce: boolean,
): FrozenUnitEscalation | null {
  if (value === undefined) return null;
  const bounds = limits(value);
  if (!enforce || !stepId) throw rejected('unitEscalation requires implementationProgress enforce');
  const pipeline = findPipeline(config, pipelineId);
  const steps = pipeline && groupPipeline(config, pipeline).steps;
  const step = steps?.find((s) => s.id === stepId);
  const ceiling = step && stepSpecialist(config, step);
  if (!ceiling) throw rejected('unitEscalation requires an assigned implementation specialist');
  if ('candidates' in value === 'useReviewSpecialist' in value)
    throw rejected('unitEscalation requires exactly one candidate source');
  const reviewer = steps?.find(
    (s) => s.id !== stepId && s.onReject?.goto === stepId && s.onReject.review,
  );
  const slugs =
    'candidates' in value
      ? value.candidates
      : value.useReviewSpecialist === true && [reviewer?.onReject?.review?.escalationSpecialist];
  if (!Array.isArray(slugs) || !slugs.length || new Set(slugs).size !== slugs.length)
    throw rejected('unitEscalation requires nonempty unique candidates');
  const candidates = slugs.map((slug) => {
    const specialist = slug && findSpecialist(config, slug);
    if (!specialist) throw rejected('unitEscalation candidate is not a configured specialist');
    return specialist;
  });
  const chains = config.chains.filter((chain) =>
    candidates.some((s) => s.runtimeChain === chain.slug),
  );
  const availability = { providers: config.providers, runtimes: config.runtimes };
  return structuredClone({ ...bounds, stepId, ceiling, candidates, chains, availability });
}

export function readFrozenUnitEscalation(
  value: FrozenUnitEscalation | null,
): FrozenUnitEscalation | null {
  if (value !== null) {
    limits(value);
    if (
      !value.ceiling?.slug ||
      !value.stepId ||
      !Array.isArray(value.candidates) ||
      !value.candidates.length ||
      !Array.isArray(value.chains)
    )
      throw rejected('unitEscalation snapshot is incomplete');
  }
  return value;
}
