import { z } from 'zod';
import { improvementSettingsGetSchema, improvementSettingsSetSchema } from './settings.ts';
import {
  improvementCancelResultSchema,
  improvementCancelSchema,
  improvementListSchema,
  improvementShowSchema,
} from './state.ts';

export const improvementRequests = [
  z.object({ method: z.literal('improvement_settings_get'), params: improvementSettingsGetSchema }),
  z.object({ method: z.literal('improvement_settings_set'), params: improvementSettingsSetSchema }),
  z.object({ method: z.literal('improvement_list'), params: improvementListSchema }),
  z.object({ method: z.literal('improvement_show'), params: improvementShowSchema }),
  z.object({ method: z.literal('improvement_cancel'), params: improvementCancelSchema }),
] as const;
