import { Layers } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { FilterField } from '../../shared/ui/forms/filters/FilterField.tsx';
import type { LevelFilter } from './specialistFilters.ts';

/** Only one level can be active. Clearing its chip restores both levels. */
export function LevelFilterField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: LevelFilter;
  onChange: (value: LevelFilter) => void;
}) {
  const { t } = useTranslation();
  return (
    <FilterField
      icon={Layers}
      label={label}
      selected={value === 'all' ? [] : [value]}
      options={[
        { value: 'project', label: t('specialists.filters.levels.project') },
        { value: 'global', label: t('specialists.filters.levels.global') },
      ]}
      onChange={(values) => {
        const next = values.at(-1);
        onChange(next === 'project' || next === 'global' ? next : 'all');
      }}
      clearLabel={t('specialists.filters.levels.all')}
    />
  );
}
