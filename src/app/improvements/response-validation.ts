import type { ConfigService } from '../../feature/swarm-config/services/index.ts';
import type { createImprovementsServices } from '../../feature/improvements/services/index.ts';
import { parseAnalysisResponse } from '../../feature/improvements/clients/index.ts';

type Validator = NonNullable<Parameters<typeof createImprovementsServices>[0]['validateResponse']>;

/** The target must still exist when the bounded call returns, not just in its input snapshot. */
export function responseValidation(config: ConfigService): Validator {
  return (value, context) => {
    const pipeline = config
      .load(context.repository)
      .pipelines.find((item) => item.id === context.pipeline);
    return parseAnalysisResponse(value, {
      ...context,
      targets: (pipeline?.steps ?? []).flatMap((step) =>
        context.changes.map((changeKind) => ({
          pipeline: context.pipeline,
          step: step.id,
          changeKind,
        })),
      ),
    });
  };
}
