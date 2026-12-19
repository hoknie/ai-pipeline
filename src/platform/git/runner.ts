import { execFile } from 'node:child_process';

import { AppError, rejected } from '../errors/index.ts';

export interface GitCall {
  cwd: string;
  args: string[];
}

export interface GitResult {
  stdout: string;
  stderr: string;
  code: number;
}

export class GitError extends AppError {
  readonly args: string[];
  readonly exitCode: number;
  readonly stderr: string;

  constructor(args: string[], exitCode: number, stderr: string) {
    super(
      'internal',
      `git ${args.join(' ')} failed (${exitCode}): ${stderr.trim() || 'no output'}`,
      {
        code: 'git.failed',
      },
    );
    this.name = 'GitError';
    this.args = args;
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

const DEFAULT_TIMEOUT_MS = 120_000;
let observer: ((call: GitCall) => void) | null = null;

export function observeGit(callback: ((call: GitCall) => void) | null): void {
  observer = callback;
}

export function runGit(
  cwd: string,
  args: string[],
  options: {
    allowFailure?: boolean;
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
    input?: string;
  } = {},
): Promise<GitResult> {
  observer?.({ cwd, args });
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      {
        cwd,
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, ...options.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
        const result = { stdout: String(stdout), stderr: String(stderr), code };
        if (code !== 0 && !options.allowFailure)
          reject(new GitError(args, code, result.stderr || (error?.message ?? '')));
        else resolve(result);
      },
    );
    if (options.input !== undefined) child.stdin?.end(options.input);
  });
}

export async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await runGit(cwd, args)).stdout.trim();
}

/** Like `runGit`, but the standard output is returned as bytes (patches may hold any encoding). */
export function runGitBuffer(
  cwd: string,
  args: string[],
  options: {
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
    maxBuffer?: number;
    rejectStderr?: boolean;
  } = {},
): Promise<Buffer> {
  observer?.({ cwd, args });
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        encoding: 'buffer',
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
        env: { ...process.env, ...options.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      },
      (error, stdout, stderr) => {
        if (error || (options.rejectStderr && stderr.length > 0)) {
          const code = typeof error?.code === 'number' ? error.code : -1;
          reject(new GitError(args, code, String(stderr) || (error?.message ?? '')));
        } else resolve(stdout);
      },
    );
  });
}

/** A git operation that cannot be done in the current state. */
export const gitFailure = (message: string): AppError => rejected(message, 'git.rejected');
