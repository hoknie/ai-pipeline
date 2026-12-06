import { z } from 'zod';
import {
  improvementDecisionPreviewSchema,
  improvementDecisionHistorySchema,
  improvementDecisionRequestSchema,
  improvementDecisionConfirmSchema,
  improvementDecisionPendingSchema,
} from './decisions.ts';
import { improvementSettingsGetSchema, improvementSettingsSetSchema } from './settings.ts';
import {
  improvementCancelResultSchema,
  improvementCancelSchema,
  improvementListSchema,
  improvementShowSchema,
  improvementPauseSchema,
} from './state.ts';

export const improvementRequests = [
  z.object({
    method: z.literal('improvement_decision_pending'),
    params: improvementDecisionPendingSchema,
  }),
  z.object({
    method: z.literal('improvement_decision_preview'),
    params: improvementDecisionPreviewSchema,
  }),
  z.object({
    method: z.literal('improvement_decision_history'),
    params: improvementDecisionHistorySchema,
  }),
  z.object({
    method: z.literal('improvement_decision_request'),
    params: improvementDecisionRequestSchema,
  }),
  z.object({
    method: z.literal('improvement_decision_confirm'),
    params: improvementDecisionConfirmSchema,
  }),
  z.object({ method: z.literal('improvement_settings_get'), params: improvementSettingsGetSchema }),
  z.object({ method: z.literal('improvement_settings_set'), params: improvementSettingsSetSchema }),
  z.object({ method: z.literal('improvement_list'), params: improvementListSchema }),
  z.object({ method: z.literal('improvement_show'), params: improvementShowSchema }),
  z.object({ method: z.literal('improvement_cancel'), params: improvementCancelSchema }),
  z.object({ method: z.literal('improvement_pause'), params: improvementPauseSchema }),
] as const;
