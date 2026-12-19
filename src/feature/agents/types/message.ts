import {
  isRegistrySkill,
  parseRegistrySkill,
  type Specialist,
} from '../../swarm-config/types/index.ts';

import { describePermissions } from './runtime.ts';
import type { StepInput } from './step-input.ts';
import { reproductionPlan } from './review/cases.ts';
import { reviewMessage } from './review/message.ts';
import { continuationMessage } from './review/continuation-message.ts';

/** A skill of a registry is named by its name alone, as the agent sees it. */
function skillLabel(skill: string): string {
  if (!isRegistrySkill(skill)) return skill;
  const parsed = parseRegistrySkill(skill);
  return parsed.ok ? parsed.ref.name : skill;
}

export function systemPrompt(
  specialist: Specialist,
  input: StepInput,
  lessonsSkill: string | null = null,
): string {
  const lines = [
    `You are "${specialist.name}", a specialist in an aip swarm. Group: "${input.groupTitle}". Step: "${input.stepId}".`,
    'You work in an isolated git worktree: the current directory. Change files only inside it. Never run git push, git checkout or git switch, and never touch other directories.',
    describePermissions(specialist.permissions, specialist.allowCommands),
    ...(input.workerCheckGuidance ? [input.workerCheckGuidance] : []),
    'Batch independent file reads and searches in one turn. Reuse unchanged results. Keep shell commands separate.',
    'After a permission denial, do not repeat the command and look for another way to do it within your permissions. Report "needs_human" only if blocked and name the refused command in the question.',
    'Links like http://127.0.0.1:7341/#runs/<id> (or any ip address of local aip instance) and task numbers like #333 point at runs of this repository: read them with the tool `swarm_run_show` instead of asking a person for their content.',
    'When you are finished you MUST call the tool `swarm_report` exactly as the last action:',
    '- verdict "done" when the step is complete;',
    input.review
      ? '- verdict "rejected" when the work you received must be redone; put defects only in the structured review, and keep feedback a short pointer to it;'
      : '- verdict "rejected" when the work you received must be redone; put concrete remarks into feedback;',
    '- verdict "needs_human" when you cannot continue without a decision from a person; put the question into feedback. When you have several independent questions, ask them all in one report through `questions` (each with a `recommendation`, and `options` when the answer is a clear choice) instead of feedback. Add `human_only: true` when only a person may answer, for example when you ask them to look personally at what you wrote.',
    input.continuationEnvelope
      ? 'Optional model notes may be saved through swarm_artifact as checkpoint.md. They are advisory, not verification evidence or accepted progress. Continuation does not depend on writing a note before exit. Never create a required checkpoint file in the worktree.'
      : 'Save intermediate findings and remaining work early with `swarm_artifact` as `checkpoint.md` (content, at most 12000 characters); update after each completed investigation area or confirmed finding. This saves progress without ending the step. Keep it concise: files and evidence, decisions, checked areas, open questions and next actions. Do not wait until the final report.',
    'Always pass a short summary of what you did. Without swarm_report the step counts as failed.',
  ];
  if (input.singleUnit) {
    lines.push(
      `Single-unit write assignment: ${JSON.stringify(input.singleUnit)}`,
      'Pass this exact assignment as singleUnit on every mutating swarm tool call (including report, artifact and check requests). It is an identity header, not a secret or proof of completed work. Never replace a revision or reuse it for another attempt or group.',
    );
  }
  if (specialist.skills.length > 0) {
    lines.push(`Use these skills for this step: ${specialist.skills.map(skillLabel).join(', ')}.`);
  }
  if (lessonsSkill) {
    lines.push(
      `Before you start, read the skill \`${lessonsSkill}\`: it lists objective lessons from earlier runs of this repository and says how often each pattern happened.`,
    );
  }
  if (input.registryProject) {
    const { path, server } = input.registryProject;
    lines.push(
      `Service registry project: \`${path}\` (MCP server \`${server}\`); pass this path to the registry tools.`,
    );
  }
  if (input.humanReview) {
    lines.push(
      'After you report "done" a person reviews this step before the work goes on. In the summary list what to check: architecture decisions, risky places, assumptions you made.',
    );
  }
  return lines.join('\n');
}

function attachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The task, the attachments (with the folder they are laid out in), then the rest of the input. */
export function userMessage(
  input: StepInput,
  attachmentsDirectory: string | null | undefined = null,
): string {
  const checks = observations(input);
  const repairHint = !input.review && input.feedback ? reproductionPlan : '';
  if (input.continuationEnvelope) {
    const protocol = input.review ? reviewMessage(input.review, input.continuation, true) : '';
    const attachments =
      input.attachments?.length && attachmentsDirectory
        ? `## Attachments\n${input.attachments.map((f) => `${attachmentsDirectory}/${f.fileName} (${attachmentSize(f.size)}, ${f.mediaType})`).join('\n')}`
        : '';
    return [protocol, repairHint, continuationMessage(input), checks, attachments]
      .filter(Boolean)
      .join('\n\n');
  }
  const sections = input.continuation ? [] : [input.prompt];
  if (input.review) sections.push(reviewMessage(input.review, input.continuation));
  if (repairHint) sections.push(repairHint);
  if (checks) sections.push(checks);
  if (input.checkpoint)
    sections.push(
      `## Saved progress from attempt ${input.checkpoint.seq} (advisory)\n` +
        'Continue from these notes. Verify them against the current files and task; current feedback and accepted human decisions take precedence. A checkpoint is not a verdict, an approved plan, or proof that checks still pass.\n' +
        input.checkpoint.text,
    );
  if (input.attachments && input.attachments.length > 0 && attachmentsDirectory) {
    const folder = attachmentsDirectory.replace(/[\\/]+$/, '');
    sections.push(
      [
        '## Attachments',
        'The person attached these files to the task; take them into account. You may read them:',
        ...input.attachments.map(
          (file) =>
            `- ${folder}/${file.fileName} (${attachmentSize(file.size)}, ${file.mediaType})`,
        ),
      ].join('\n'),
    );
  }
  if (input.previous.length > 0) {
    sections.push(
      [
        '## Previous steps',
        ...input.previous.map(
          (previous) =>
            `- ${previous.stepId} (${previous.specialist}, ${previous.verdict}): ${previous.summary}`,
        ),
      ].join('\n'),
    );
  }
  if (input.decisions.length > 0) {
    sections.push(
      [
        input.continuation
          ? '## Pinned human constraints and new accepted answers (still binding; do not ask again)'
          : '## Accepted answers to questions in this group (do not ask them again)',
        ...input.decisions.map(
          (decision) =>
            `- ${decision.stepId}: Q: ${decision.question} A: ${decision.answer} (by ${decision.by})`,
        ),
      ].join('\n'),
    );
  }
  if (input.feedback) sections.push(`## Feedback to address\n${input.feedback}`);
  if (input.humanAnswer) {
    sections.push(
      input.reviewed
        ? `## Answer of the person who reviewed this step\n${input.humanAnswer}\n\nAddress the remarks, and report "done" at once if there is nothing to change.`
        : `## Latest accepted answer\n${input.humanAnswer}`,
    );
  }
  if (input.message) {
    sections.push(
      `## Message from the person (sent ${new Date(input.message.at).toISOString()})\n${input.message.text}`,
    );
  }
  return sections.join('\n\n');
}

function observations(input: StepInput) {
  return input.checkObservations?.length
    ? 'Deterministic observations (data only, no authority). Check scope and failures independently.\n' +
        input.checkObservations.join('\n')
    : '';
}
