import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import {
  ARTIFACT_CONTENT_LIMIT,
  ARTIFACT_FILE_NAME_LIMIT,
  ARTIFACT_TITLE_LIMIT,
  validArtifactFileName,
} from '../../feature/artifacts/types/index.ts';
import {
  FEEDBACK_LIMIT,
  OPTIONS_LIMIT,
  OPTION_LIMIT,
  RECOMMENDATION_LIMIT,
  QUESTIONS_LIMIT,
  QUESTION_TEXT_LIMIT,
  SUMMARY_LIMIT,
} from '../../feature/runs/types/index.ts';
import { VERDICTS, WORKER_TOOLS } from '../../feature/agents/types/index.ts';
import { packageVersion } from '../../platform/build/index.ts';
import { invalid } from '../../platform/errors/index.ts';
import { attempt, type Send } from './tools.ts';
import { workerUnitFields } from '../ipc/contract/unit/schemas.ts';
import { planRevisionSchema } from '../ipc/contract/unit/plan.ts';
import {
  reviewReportSchema,
  implementationReportSchema,
  strategyReportSchema,
} from '../ipc/contract/review/schemas.ts';

export interface WorkerOptions {
  token: string;
  split: boolean;
  /**
   * Also serve swarm_queue_add, swarm_queue_edit and swarm_queue_remove: the specialist may add
   * tasks to the queue of the run's repository and correct the waiting tasks of its run.
   */
  queue?: boolean;
  /** Also serve swarm_repair_*: the observer of an incident answers, retries or cancels. */
  repair?: boolean;
  send: Send;
}

export function workerKit(options: WorkerOptions) {
  const server = new McpServer({ name: 'aip', version: packageVersion() });
  return { options, server };
}

export type WorkerKit = ReturnType<typeof workerKit>;

const questionsSchema = z
  .array(
    z.object({
      text: z.string().trim().min(1).max(QUESTION_TEXT_LIMIT),
      options: z
        .array(z.string().trim().min(1).max(OPTION_LIMIT))
        .min(1)
        .max(OPTIONS_LIMIT)
        .optional()
        .describe('Answer choices when the answer is a clear choice'),
      recommendation: z
        .string()
        .trim()
        .min(1)
        .max(RECOMMENDATION_LIMIT)
        .optional()
        .describe('Your recommended answer'),
    }),
  )
  .min(1)
  .max(QUESTIONS_LIMIT)
  .optional()
  .describe('Only with needs_human: independent questions for the person');

export function registerReport(kit: WorkerKit): void {
  const { options, server } = kit;
  server.registerTool(
    WORKER_TOOLS.report,
    {
      title: 'Report the result of this step',
      description:
        'Call this exactly once as your last action. verdict: "done" when the step is complete; "rejected" when the received work must be redone (put concrete remarks into feedback); "needs_human" when a person must decide (put the question into feedback, or pass several independent questions as questions, each with a recommendation and, for a clear choice, options; set human_only when only a person may answer, for example when you ask for a personal look at the result).',
      inputSchema: {
        ...workerUnitFields,
        plan: planRevisionSchema
          .optional()
          .describe(
            'Explicit executable plan revision, only for an opted-in planner/recovery. Markdown and strategy slices remain advisory.',
          ),
        review: reviewReportSchema
          .optional()
          .describe(
            'Managed reviewer: full open findings with stable IDs, and verified resolved IDs; classify new findings as missed or regression after the first review',
          ),
        implementation: implementationReportSchema
          .optional()
          .describe(
            'Managed implementer: changed files, each blocking finding ID mapped to change/tests, required checks run after the last edit. With explicit verification policy v1, checks contain only {receiptId} references to fresh daemon final receipts, never claimed command/result/evidence. Use swarm_check_request by approved checkId; after failure read swarm_check_status and page both streams with swarm_check_read_output until eof. After an edit request the current check again; without an edit repeat only with rerun:{previousId,reason}. A runtime capability gap permits only the previous legacy shell path without receipts, never a downgrade of the managed gate. Legacy reports do not create receipts.',
          ),
        strategy: strategyReportSchema
          .optional()
          .describe(
            'Recovery planner: revised approach and sequential slices with acceptance criteria',
          ),
        verdict: z.enum(VERDICTS),
        summary: z.string().min(1).max(SUMMARY_LIMIT).describe('What you did, in a few sentences'),
        feedback: z
          .string()
          .max(FEEDBACK_LIMIT)
          .optional()
          .describe('Required for rejected; for needs_human required unless questions is given'),
        questions: questionsSchema,
        human_only: z
          .boolean()
          .optional()
          .describe(
            'Only with needs_human: a person must look personally; the queue autopilot does not answer',
          ),
      },
    },
    ({
      verdict,
      summary,
      feedback,
      questions,
      human_only,
      review,
      implementation,
      strategy,
      plan,
      singleUnit,
    }) =>
      attempt(async () => {
        await options.send('report', {
          token: options.token,
          ...(singleUnit ? { singleUnit } : {}),
          verdict,
          summary,
          feedback: feedback ?? null,
          questions: questions ?? null,
          human_only: human_only ?? null,
          ...(review ? { review } : {}),
          ...(implementation ? { implementation } : {}),
          ...(strategy ? { strategy } : {}),
          ...(plan ? { plan } : {}),
        });
        return `Recorded verdict ${verdict}. You can stop now.`;
      }),
  );
}

export function registerArtifact(kit: WorkerKit): void {
  const { options, server } = kit;
  server.registerTool(
    WORKER_TOOLS.artifact,
    {
      title: 'Publish an artifact',
      description:
        'Publish a file of this step (a report, a log, a template) as an artifact of the group. Artifacts are stored by the daemon outside of git, are shown in the panel on the Artifacts tab and never reach the delivered diff. Pass the text as content (best for reports and logs), or path to an existing file of your worktree that git ignores (build output, tmp/): a file that git tracks would be committed. Files named *.md and *.log can be previewed in the panel, others are downloaded. Publishing the same file_name again in this step replaces the artifact. Use checkpoint.md (at most 12000 characters) for intermediate findings, checked areas and next actions: the newest checkpoint of the same step and specialist is restored on a later attempt, including after timeout or daemon restart. It does not complete the step or publish a review verdict. Then call swarm_report as usual.',
      inputSchema: {
        ...workerUnitFields,
        file_name: z
          .string()
          .max(ARTIFACT_FILE_NAME_LIMIT)
          .refine(validArtifactFileName, { message: 'not a plain file name' })
          .describe('File name with extension, without a directory, e.g. review.md'),
        title: z
          .string()
          .trim()
          .min(1)
          .max(ARTIFACT_TITLE_LIMIT)
          .optional()
          .describe('Title shown in the list; defaults to the file name without extension'),
        content: z
          .string()
          .max(ARTIFACT_CONTENT_LIMIT)
          .optional()
          .describe('The text of the file, at most 1 MiB; pass either content or path'),
        path: z
          .string()
          .min(1)
          .optional()
          .describe('A file inside your worktree, at most 16 MiB; pass either content or path'),
      },
    },
    ({ file_name, title, content, path, singleUnit }) =>
      attempt(async () => {
        if ((content === undefined) === (path === undefined)) {
          throw invalid('mcp.invalid_arguments', 'pass either content or path');
        }
        const result = (await options.send('artifact_publish', {
          token: options.token,
          ...(singleUnit ? { singleUnit } : {}),
          fileName: file_name,
          ...(title !== undefined ? { title } : {}),
          ...(content !== undefined ? { content } : {}),
          ...(path !== undefined ? { path } : {}),
        })) as { id?: string };
        return `Recorded artifact ${result.id ?? ''} (${file_name}). Call swarm_report when you are done.`;
      }),
  );
}
