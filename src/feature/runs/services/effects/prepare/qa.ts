import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { matchesPattern } from '../../../../agents/types/index.ts';
import { launchProcess } from '../../../../agents/services/index.ts';
import { findSpecialist } from '../../../../swarm-config/types/index.ts';
import { isSkipped, stepsOf } from '../../../types/index.ts';
import type { EffectDependencies, Prepared } from '../context.ts';
import { trackExitObservation, type RunningAgents } from '../running.ts';
import { waitingToSpawn } from '../conversations/before-spawn.ts';

function hasScript(file: string) {
  if (!existsSync(file)) return false;
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!value || typeof value !== 'object' || !('scripts' in value)) return false;
  const scripts = value.scripts;
  return (
    scripts &&
    typeof scripts === 'object' &&
    'typecheck' in scripts &&
    typeof scripts.typecheck === 'string' &&
    scripts.typecheck.trim().length > 0
  );
}
function qaCommand(root: string, allow: string[], label: string) {
  const command = hasScript(join(root, 'package.json'))
    ? 'npm run typecheck'
    : existsSync(join(root, 'tsconfig.json'))
      ? 'node_modules/.bin/tsc --noEmit'
      : null;
  if (command && !allow.some((pattern) => matchesPattern(command, pattern)))
    throw new Error(label + ' check is not authorized: ' + command);
  return command;
}

function typecheckPolicy({ state, group, attempt, specialist }: Prepared) {
  const { run } = state;
  if (run.probeOf || !state.groups.includes(group)) return;
  if (specialist.slug === 'qa') return { owner: specialist, label: 'Pre-QA' };
  const review = attempt.input.review;
  if (review && (review.role !== 'review' || review.audit?.stage === 'design')) return;
  const steps = stepsOf(run, group);
  const step = steps[attempt.stepIndex];
  if (!step || step.onReject?.review?.protocol === 'plan') return;
  if (!review && !step.onReject && specialist.slug !== 'reviewer') return;
  const next = steps.slice(attempt.stepIndex + 1).find((s) => !isSkipped(run, s.id));
  if (next?.specialist !== 'qa') return;
  // Run the upcoming QA gate under its own policy. Keep the reviewer read-only.
  const owner = findSpecialist(run.config, next.specialist);
  if (owner) return { owner, label: 'Pre-review' };
}

/** Like a command action, wait for the supervised command outside the engine queue.
 * Never parse its log as model output, or forward agent credentials. */
export async function checkBeforeReviewOrQa(
  deps: EffectDependencies,
  running: RunningAgents,
  p: Prepared,
  directory: string,
  begin: () => Promise<void>,
  fail: (message: string) => Promise<void>,
) {
  const { state, key, worktree } = p;
  const policy = typecheckPolicy(p);
  if (!policy) return begin();
  const { owner, label } = policy;
  if (running.process(key) || !(await waitingToSpawn(deps.context, state, key))) return;
  let command;
  try {
    command = qaCommand(worktree, owner.allowCommands, label);
  } catch (error) {
    return fail((error as Error).message);
  }
  if (!command) return begin();
  if (owner.permissions === 'read') return fail(label + ' typecheck needs command permissions');
  const [bin, ...args] = command.split(' ');
  const logPath = join(directory, 'typecheck.log');
  const { PATH, TMPDIR, LANG } = deps.environment;
  const child = launchProcess(
    { command: bin!, args, env: {}, files: [], sessionId: null },
    {
      cwd: worktree,
      logPath,
      environment: { PATH, TMPDIR, LANG, HOME: directory, CI: '1', npm_config_offline: 'true' },
      graceMs: deps.graceMs,
      drainMs: deps.timings.drainMs,
      parser: {
        push() {},
        usage: () => null,
        outcome: () => ({ sessionId: null, usage: null, error: null, denials: [] }),
      },
    },
  );
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    child.stop();
  }, 300_000);
  running.add(key, child, timer);
  trackExitObservation(
    running,
    child.exited.then((exit) => {
      clearTimeout(timer);
      if (child.pid !== undefined) deps.agentExit.agentGone({ pid: child.pid, ...key });
      return deps.context.serial(async () => {
        running.remove(key);
        if (!(await waitingToSpawn(deps.context, state, key))) return;
        if (expired || exit.spawnError || exit.code !== 0)
          return fail(
            `${label} ${command} failed (${expired ? 'timeout' : (exit.spawnError ?? exit.code)}). See ${logPath}`,
          );
        p.revisionChecks = `${label}: ${command} exited 0 on this worktree.`;
        try {
          await begin();
        } catch (error) {
          await fail((error as Error).message);
        }
      });
    }),
  );
}
