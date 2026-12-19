import { useTranslation } from 'react-i18next';

import type { WriteLevel } from '../../../../shared/api/types.ts';
import { catalogOf, MANAGED_KEY, withManaged } from '../managed/context.ts';
import { ManagedStep } from '../managed/ManagedStep.tsx';
import type { StepDraft } from '../steps/draft.ts';
import { StepOverrideCard, type OverrideCardProps } from './StepOverrideCard.tsx';
import type { VariantDraft } from './variantDraft.ts';

const PROMPT_HINT_LENGTH = 40;
export const promptHint = (text: string) =>
  text.length > PROMPT_HINT_LENGTH ? `${text.slice(0, PROMPT_HINT_LENGTH)}…` : text;

export function StepVariantCard(
  props: Pick<OverrideCardProps, 'options' | 'view' | 'disabled' | 'errors' | 'onChange'> & {
    step: StepDraft;
    id: string;
    steps: StepDraft[];
    variant: VariantDraft;
    level: WriteLevel;
  },
) {
  const { t } = useTranslation();
  const { step, id, steps, variant, level, errors, onChange, ...shared } = props;
  const override = variant.steps.get(step.key) ?? {};
  const managed = (error: { path: string }) => error.path.includes(`.${MANAGED_KEY}`);
  return (
    <StepOverrideCard
      {...shared}
      idPrefix={`variant-${variant.key}-step-${step.key}`}
      title={t('variants.stepCard', { id })}
      override={override}
      baseSpecialist={step.specialist}
      basePrompt={promptHint(step.additionalPrompt)}
      errors={errors.filter((error) => !managed(error))}
      onChange={onChange}
    >
      <ManagedStep
        {...shared}
        value={override.extra?.[MANAGED_KEY]}
        inherited={step.managedImplementation}
        variant
        level={level}
        catalog={catalogOf(
          steps.filter((candidate) => !variant.skipKeys.includes(candidate.key)),
          step,
        )}
        specialist={override.specialist ?? step.specialist}
        override={override}
        skipped={variant.skipKeys.includes(step.key)}
        errors={errors.filter(managed)}
        onChange={(value) => onChange(withManaged(override, value))}
      />
    </StepOverrideCard>
  );
}
