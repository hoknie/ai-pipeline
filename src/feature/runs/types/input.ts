import type {
  HumanDecision,
  PreviousStep,
  ReviewAssignment,
  StepInput,
} from '../../agents/types/index.ts';
import { buildPrompt } from '../../swarm-config/types/index.ts';
import { type Group, type Pending, isSplitGroup, stepsOf } from './group.ts';
import { type Run, runPipeline, specialistOfStep } from './run.ts';
import { findingsText, reviewAssignment } from './review/history.ts';
import type { Attempt } from './attempt.ts';
import { projectContinuation } from './continuation/project.ts';

export function buildInput(
  run: Run,
  group: Group,
  pending: Pending,
  resumedFrom?: Attempt,
  context?: { originalTask?: string; review?: ReviewAssignment; generation?: number | null },
): StepInput {
  const step = stepsOf(run, group)[pending.stepIndex];
  if (!step) throw new Error(`step ${pending.stepIndex} does not exist`);
  const specialist = specialistOfStep(run, group, step);
  if (!specialist) throw new Error(`specialist ${step.specialist} does not exist`);
  const review = context?.review ?? reviewAssignment(run, group, pending);
  const continuation = continuationOf(group, step.id, review, resumedFrom);
  const reports = group.attempts.filter(
    (attempt) => attempt.status === 'finished' && attempt.report,
  );
  const latest = new Map(reports.map((attempt) => [attempt.stepId, attempt]));
  const attempts = review ? latestOutcomes(reports) : reports;
  const previous = previousSteps(group, continuation ? [] : attempts, latest, !!review);
  const input: StepInput = {
    ...(review ? { review: structuredClone(review) } : {}),
    ...(review ? { decisionCount: group.decisions.length } : {}),
    ...(continuation ? { continuation } : {}),
    prompt: continuation
      ? ''
      : buildPrompt(specialist.prompt, group.task, step.additionalPrompt ?? null) +
        splitInstruction(run, group),
    groupTitle: group.title,
    stepId: step.id,
    specialistName: specialist.name,
    skills: [...specialist.skills],
    previous,
    feedback: review
      ? reviewFeedback(pending.feedback, review, reports, run.continuationEnvelope?.version === 1)
      : pending.feedback,
    humanAnswer:
      review && group.decisions.some((decision) => decision.answer === pending.humanAnswer)
        ? null
        : pending.humanAnswer,
    ...(pending.message ? { message: { ...pending.message } } : {}),
    decisions: group.decisions
      .filter(
        (decision, index) =>
          !continuation ||
          decision.by === 'human' ||
          index >= resumedFrom!.input.decisionDelivery!.count,
      )
      .map((decision) => ({
        ...decision,
        question: review ? decisionQuestion(group, decision) : decision.question,
      })),
    ...(step.humanReview ? { humanReview: true } : {}),
    ...(pending.reviewed ? { reviewed: true } : {}),
    ...(!continuation && run.attachments.length > 0
      ? {
          attachments: run.attachments.map(({ fileName, size, mediaType }) => ({
            fileName,
            size,
            mediaType,
          })),
        }
      : {}),
  };
  if (run.continuationEnvelope?.version === 1)
    input.continuationEnvelope = projectContinuation(
      run,
      group,
      pending,
      input,
      buildPrompt(specialist.prompt, group.task, step.additionalPrompt ?? null) +
        splitInstruction(run, group),
      (attempt) => outcomeSummary(group, attempt),
      context?.originalTask,
      (decision) => (review ? decisionQuestion(group, decision) : decision.question),
    );
  if (input.continuationEnvelope && context?.generation !== undefined)
    input.continuationEnvelope.provenance.generation = context.generation;
  return input;
}

function previousSteps(
  group: Group,
  attempts: Attempt[],
  latest: Map<string, Attempt>,
  review: boolean,
): PreviousStep[] {
  return attempts.flatMap((attempt) =>
    attempt.status === 'finished' && attempt.report
      ? [
          {
            stepId: attempt.stepId,
            specialist: attempt.specialist,
            verdict: attempt.report.verdict,
            summary: [
              review ? outcomeSummary(group, attempt) : attempt.report.summary,
              !review && latest.get(attempt.stepId) === attempt && attempt.report.review
                ? findingsText(attempt.report.review.findings)
                : '',
            ]
              .filter(Boolean)
              .join('\n\n'),
          },
        ]
      : [],
  );
}

/** A question must not overwrite the last substantive completed result of a step. */
function latestOutcomes(reports: Attempt[]): Attempt[] {
  const latest = new Map<string, Attempt>();
  for (const attempt of reports) {
    if (
      attempt.report?.verdict !== 'needs_human' ||
      !latest.has(attempt.stepId) ||
      latest.get(attempt.stepId)?.report?.verdict === 'needs_human'
    )
      latest.set(attempt.stepId, attempt);
  }
  return [...latest.values()];
}

/** Compatibility and CLI-state availability are proved by the caller, not inferred from resume. */
function continuationOf(
  group: Group,
  stepId: string,
  review: ReviewAssignment | undefined,
  from: Attempt | undefined,
): StepInput['continuation'] {
  if (
    !review ||
    !from ||
    !group.attempts.includes(from) ||
    from.stepId !== stepId ||
    from.generation === null ||
    !from.sessionId ||
    from.input.decisionDelivery?.generation !== from.generation ||
    !Number.isInteger(from.input.decisionDelivery.count) ||
    from.input.decisionDelivery.count < 0 ||
    from.input.decisionDelivery.count > group.decisions.length
  )
    return undefined;
  return {
    generation: from.generation,
    afterSeq: from.seq,
    strategyChanged:
      JSON.stringify(review.strategy) !== JSON.stringify(from.input.review?.strategy),
  };
}

/** Keep the latest useful outcome, but do not replay details already carried by the ledger. */
export function outcomeSummary(group: Group, attempt: Attempt): string {
  let summary = attempt.report!.summary;
  const findings = group.attempts.flatMap((item) => item.report?.review?.findings ?? []);
  const fragments = findings.map((finding) => findingsText([finding]));
  if (
    findings.some((finding) =>
      [finding.scenario, finding.expected, finding.evidence, finding.reason].includes(
        summary.trim(),
      ),
    )
  )
    return 'See the current structured handoff.';
  for (const fragment of fragments) {
    if (fragment.trim()) {
      // Findings are quoted blocks/lines, not a vocabulary to delete from useful prose.
      summary = `\n${summary}\n`.replaceAll(`\n${fragment}\n`, '\n').trim();
    }
  }
  return summary.trim() || 'See the current structured handoff.';
}

function reviewFeedback(
  feedback: string | null,
  review: ReviewAssignment,
  reports: Attempt[],
  envelope: boolean,
): string | null {
  if (
    feedback === findingsText(review.findings) ||
    reports.some(
      (attempt) =>
        attempt.report?.review &&
        attempt.report.feedback === feedback &&
        duplicatesFindings(feedback, attempt.report.review.findings),
    )
  )
    return null;
  if (!feedback || !envelope) return feedback;
  const snapshots = [
    review.findings,
    ...reports.flatMap((a) => (a.report?.review ? [a.report.review.findings] : [])),
  ];
  for (const findings of snapshots) {
    if (!findings.length) continue;
    feedback = `\n${feedback}\n`
      .replaceAll(`\n${findingsText(findings)}\n`, '\nSee the current structured handoff.\n')
      .slice(1, -1);
  }
  return feedback;
}

function duplicatesFindings(text: string | null, findings: ReviewAssignment['findings']): boolean {
  if (!text) return false;
  return (
    text === findingsText(findings) ||
    findings.some((finding) =>
      [finding.scenario, finding.expected, finding.evidence, finding.reason].includes(text),
    )
  );
}

/** Only daemon-owned quoted context is projected out; answers and arbitrary questions stay verbatim. */
export function decisionQuestion(group: Group, decision: HumanDecision): string {
  const asking = group.attempts.find((attempt) => attempt.seq === decision.attemptSeq);
  if (!asking?.report) return decision.question;
  const question = decision.question;
  if (
    asking.input.review?.role === 'review' &&
    asking.report.verdict === 'rejected' &&
    asking.report.review
  ) {
    const prefix =
      /^review (?:limit exhausted \(\d+ rejections, limit \d+\)|stalled for \d+ revisions(?: after strategy recovery)?)\. Choose a revised scope, a different implementation strategy or specialist, or explicitly authorize one more attempt\. Counters are not reset\./.exec(
        question,
      )?.[0];
    if (prefix && question === `${prefix}\n\n${findingsText(asking.report.review.findings)}`)
      return `${prefix}\n\nHistorical finding order: ${asking.report.review.findings
        .map((finding, index) => `${index + 1}. [${finding.id}] ${finding.file}`)
        .join(
          '; ',
        )}. Interpret positional answers using this order, not the current ledger. Full question and snapshot: attempt ${asking.seq}.`;
  }
  if (asking.input.humanReview && asking.report.verdict === 'done') {
    const prefix = /^Step `[^`]+` is done and waits for your review\. Summary:\n/.exec(
      question,
    )?.[0];
    const suffix = '\n\nAnswer to accept, or describe what to change.';
    if (prefix && question === `${prefix}${asking.report.summary.trim()}${suffix}`) {
      // Human approval refers to this exact statement. Only an entire quoted ledger is
      // redundant; individual words/lines ("not", "null", ...) are never safe to cut.
      let summary = asking.report.summary.trim();
      for (const item of group.attempts) {
        const findings = item.report?.review?.findings;
        if (!findings?.length) continue;
        const block = findingsText(findings);
        summary = `\n${summary}\n`
          .replaceAll(
            `\n${block}\n`,
            `\nFinding snapshot: ${findings.map((f) => `[${f.id}] ${f.file}`).join('; ')} (attempt ${item.seq}).\n`,
          )
          .trim();
      }
      return `${prefix}${summary}${suffix}`;
    }
  }
  return question;
}

function splitInstruction(run: Run, group: Group): string {
  if (!isSplitGroup(group)) return '';
  return `\n\n${splitInstructionText(runPipeline(run).split?.maxGroups ?? 1)}`;
}

/** The instruction the split step adds to the prompt of its specialist. */
export function splitInstructionText(maxGroups: number | string): string {
  return `Split this task into independent groups of work that can be done in parallel without touching the same files where possible. Call the tool \`swarm_split\` with 1 to ${maxGroups} groups, each with a short title and a self-contained task, then call \`swarm_report\` with verdict "done".`;
}

/** The fixed part of the task of the commit message author; the run adds its own sections. */
export const MESSAGE_INSTRUCTIONS = (run: string): string[] => [
  `Write a git commit message for the changes of run ${run}. The first line is a short subject; a body, if any, follows after a blank line.`,
  `Report the full message as the summary of swarm_report with verdict "done". Do not change any files.`,
  'The summary becomes the commit message verbatim: it holds the message and nothing else, with no preface, no explanation of your choices, no quotes and no code fences.',
];

/** The fixed part of the task of the resolver; the run adds its own sections. */
export const RESOLVE_INSTRUCTIONS = (run: string): string[] => [
  `Your working directory holds the user's current working tree with the changes of run ${run} applied on top. The files below contain git conflict markers (<<<<<<<, =======, >>>>>>>) where the changes of the run and the user's own edits collide.`,
  'Resolve every conflict so that both the edits of the user and the intent of the run are kept. Remove every conflict marker, run the checks of the project if you can, and report done. Report rejected if the conflicts cannot be resolved safely.',
  'Run the checks in the foreground and wait for their result in the same shell command, with a timeout long enough for the whole check (up to 10 minutes). Never start them in the background and never wait for them with `pgrep`, `pkill` or `sleep` loops: the name of the check command also appears in the command lines of other agents and of your own shell, so such a wait never ends.',
];

/** A run named in a task: by id (with a group from a panel link) or by its task number. */
export type RunReference =
  { kind: 'id'; id: string; group: string | null } | { kind: 'number'; number: number };

const RUN_ID = /^[a-z0-9]+$/;
const PANEL_LINK = /#runs\/([^/?#\s]+)(?:\/([^/?#\s]+))?/;

function decode(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

/**
 * Reads a run reference: a panel link with `#runs/<run>[/<group>…]` (host and port do not matter),
 * a task number `333` or `#333`, or a run id. Anything else gives null.
 */
export function parseRunReference(text: string): RunReference | null {
  const value = text.trim();
  const link = PANEL_LINK.exec(value);
  if (link) {
    const id = decode(link[1] ?? '');
    if (id === null || !RUN_ID.test(id)) return null;
    const group = link[2] === undefined ? null : decode(link[2]);
    if (link[2] !== undefined && (group === null || group === '')) return null;
    return { kind: 'id', id, group };
  }
  const number = /^#?(\d+)$/.exec(value);
  if (number) return { kind: 'number', number: Number(number[1]) };
  if (RUN_ID.test(value)) return { kind: 'id', id: value, group: null };
  return null;
}
