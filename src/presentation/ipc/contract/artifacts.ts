import {
  ARTIFACT_CONTENT_LIMIT,
  ARTIFACT_FILE_NAME_LIMIT,
  ARTIFACT_TITLE_LIMIT,
  validArtifactFileName,
} from '../../../feature/artifacts/types/index.ts';
import { target } from './runs.ts';
import { z } from 'zod';
import { workerUnitFields } from './unit/schemas.ts';
import { VERIFICATION_LOG_PAGE_MAX } from '../../../feature/runs/types/index.ts';

export const verificationLogScopeSchema = z.object({
  runId: z.string().min(1),
  groupId: z.string().min(1),
  stepId: z.string().min(1),
  unitId: z.string().min(1),
  attemptSeq: z.number().int().positive(),
  generation: z.number().int().nonnegative().nullable(),
  invocationId: z.string().min(1),
});
const verificationLogRead = {
  scope: verificationLogScopeSchema,
  logRef: z.string().uuid(),
  token: z.string().min(1).optional(),
};

/** A file a specialist publishes outside of git: exactly one of `content` and `path`. */
export const artifactPublishParams = z
  .object({
    ...workerUnitFields,
    token: z.string().min(1),
    fileName: z
      .string()
      .max(ARTIFACT_FILE_NAME_LIMIT)
      .refine(validArtifactFileName, { message: 'not a plain file name' }),
    title: z.string().trim().min(1).max(ARTIFACT_TITLE_LIMIT).optional(),
    content: z.string().max(ARTIFACT_CONTENT_LIMIT).optional(),
    path: z.string().min(1).optional(),
  })
  .refine((params) => (params.content === undefined) !== (params.path === undefined), {
    message: 'pass either content or path',
  });

export const artifactsRequests = [
  z.object({ method: z.literal('verification_log'), params: z.object(verificationLogRead) }),
  z.object({
    method: z.literal('verification_log_page'),
    params: z.object({
      ...verificationLogRead,
      stream: z.enum(['stdout', 'stderr']),
      offset: z.number().int().nonnegative(),
      limit: z.number().int().min(1).max(VERIFICATION_LOG_PAGE_MAX),
    }),
  }),
  z.object({ method: z.literal('group_artifacts'), params: z.object(target) }),
  z.object({
    method: z.literal('artifact'),
    params: z.object({ ...target, id: z.string().min(1) }),
  }),
  z.object({ method: z.literal('artifact_publish'), params: artifactPublishParams }),
  z.object({
    method: z.literal('attachment'),
    params: z.object({ runId: z.string().min(1), id: z.string().min(1) }),
  }),
] as const;
