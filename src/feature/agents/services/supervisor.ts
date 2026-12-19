import { spawn, type ChildProcess } from 'node:child_process';
import {
  appendFileSync,
  createWriteStream,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  type WriteStream,
} from 'node:fs';
import { dirname } from 'node:path';
import { createInterface, type Interface } from 'node:readline';
import { processGroupGone, watchDescendants } from '../../../platform/process/index.ts';

import type { Launch, OutputParser, RunOutcome, Usage } from '../types/index.ts';

export const STOP_GRACE_MS = 10_000;
export const DRAIN_MS = 2_000;

export interface ProcessExit {
  /** Confirmed spawn, not merely an allocated PID or a launch attempt. */
  started?: boolean;
  /** Cumulative writer interval captured before submitting the exit outcome. */
  writerElapsedMs?: number;
  treeExited?: boolean;
  /** Strict adapter evidence at EOF, independent of legacy outcome.usage. */
  measuredUsage?: Usage | null;
  code: number | null;
  signal: NodeJS.Signals | null;
  outcome: RunOutcome;
  spawnError: string | null;
}

export interface SupervisedProcess {
  readonly started?: Promise<boolean>;
  /** Resolves only on whole-tree proof; an uncontained tree may remain unknown forever. */
  readonly treeExited?: Promise<void>;
  readonly pid: number | undefined;
  stop(): void;
  readonly exited: Promise<ProcessExit>;
}

export interface LaunchOptions {
  onObservation?: (fact: import('../types/index.ts').AgentObservation) => void;
  onLifecycle?: (kind: 'process' | 'output' | 'stop', boundary: 'begin' | 'end' | 'point') => void;
  cwd: string;
  logPath: string;
  parser: OutputParser;
  environment: NodeJS.ProcessEnv;
  graceMs?: number;
  /** How long the output is drained after the process exited; defaults to 2 s. */
  drainMs?: number;
  /** Called when the usage of the parser changed after a line of output. */
  onUsage?: (usage: Usage) => void;
  /** Called as soon as the CLI reveals its session, before exit or timeout. */
  onSession?: (sessionId: string) => void;
  /** When set, the moment each log line was written is appended there as `<line>\t<ms>`. */
  timesPath?: string;
  /** Called once new lines of the log are on disk. */
  onLog?: () => void;
  /** External sandbox guarantees descendants cannot escape the original process group. */
  processTreeContained?: boolean;
  /** Track the single-writer tree; legacy launches keep their original lifecycle. */
  watchWriterTree?: boolean;
}

/** Writes `<line>\t<ms>` for each new log line; does nothing without a times file. */
function lineStamper(options: LaunchOptions): (lines: number) => void {
  // Lines already in the log (an executor may have added some) keep their numbers.
  let lineCount = 0;
  if (options.timesPath) {
    try {
      for (const char of readFileSync(options.logPath, 'utf8')) if (char === '\n') lineCount += 1;
    } catch {
      lineCount = 0;
    }
  }
  return (lines) => {
    if (!options.timesPath || lines <= 0) return;
    const now = Date.now();
    let text = '';
    for (let index = 0; index < lines; index += 1) text += `${lineCount + index}\t${now}\n`;
    lineCount += lines;
    try {
      appendFileSync(options.timesPath, text);
    } catch {
      // the journal works without times
    }
  };
}

/** A process that never started: the log gets the error, the exit is ready at once. */
function failedLaunch(log: WriteStream, options: LaunchOptions, error: string): SupervisedProcess {
  const failure: ProcessExit = {
    started: false,
    treeExited: true,
    code: null,
    signal: null,
    outcome: options.parser.outcome(),
    spawnError: error,
  };
  return {
    pid: undefined,
    started: Promise.resolve(false),
    treeExited: Promise.resolve(),
    stop() {},
    exited: new Promise((resolve) => {
      log.end(`[aip] spawn failed: ${error}\n`, () => resolve(failure));
    }),
  };
}

/** Writes the output to the log, feeds stdout to the parser and reports changed usage. */
function readOutput(
  child: ChildProcess,
  log: WriteStream,
  options: LaunchOptions,
  stamp: (lines: number) => void,
): Interface {
  child.stdout!.on('data', () => options.onLifecycle?.('output', 'point'));
  const stdout = createInterface({ input: child.stdout! });
  let reported: Usage | null = null;
  let sessionReported: string | null = null;
  const grew = () => options.onLog?.();
  stdout.on('line', (line) => {
    log.write(`${line}\n`, grew);
    stamp(1);
    options.parser.push(line);
    for (const fact of options.parser.observations?.() ?? []) options.onObservation?.(fact);
    if (options.onSession) {
      const session = options.parser.outcome().sessionId;
      if (session && session !== sessionReported) {
        sessionReported = session;
        options.onSession(session);
      }
    }
    if (!options.onUsage) return;
    const usage = options.parser.usage();
    if (
      usage !== null &&
      (reported === null ||
        reported.inputTokens !== usage.inputTokens ||
        reported.outputTokens !== usage.outputTokens)
    ) {
      reported = usage;
      options.onUsage(usage);
    }
  });
  child.stderr!.on('data', (chunk: Buffer) => {
    options.onLifecycle?.('output', 'point');
    log.write(chunk, grew);
    stamp(chunk.filter((byte) => byte === 10).length);
  });
  return stdout;
}

/** Sends a signal to the process group of the child, or to the child alone. */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      return;
    }
  }
}

interface Watched {
  child: ChildProcess;
  log: WriteStream;
  stdout: Interface;
  options: LaunchOptions;
  stamp: (lines: number) => void;
  cleanup: () => void;
}

/** The exit of the child, resolved once its log is on disk. */
function exitOf(watched: Watched): Promise<ProcessExit> {
  const { child, log, stdout, options, stamp } = watched;
  return new Promise<ProcessExit>((resolve) => {
    let settled = false;
    let started = false;
    child.once('spawn', () => {
      started = true;
      options.onLifecycle?.('process', 'begin');
    });
    let spawnError: string | null = null;
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      watched.cleanup();
      stdout.close();
      stamp(1);
      if (started && options.parser.finish) {
        options.parser.finish();
        for (const fact of options.parser.observations?.() ?? []) options.onObservation?.(fact);
      }
      const exit = {
        code,
        signal,
        outcome: options.parser.outcome(),
        ...(options.parser.measuredUsage && {
          measuredUsage: child.stdout?.readableEnded ? options.parser.measuredUsage() : null,
        }),
        spawnError,
        started,
      };
      // Resolved once the log is on disk: a reader after the exit sees its last line.
      log.end(
        `[aip] exited code=${code} signal=${signal}${spawnError ? ` error=${spawnError}` : ''}\n`,
        () => {
          options.onLog?.();
          resolve({
            ...exit,
            treeExited: processGroupGone(child.pid, options.processTreeContained),
          });
        },
      );
    };
    child.once('error', (error) => {
      spawnError = error.message;
      finish(null, null);
    });
    child.once('exit', (code, signal) => {
      options.onLifecycle?.('process', 'end');
      setTimeout(() => finish(code, signal), options.drainMs ?? DRAIN_MS).unref();
    });
    child.once('close', finish);
  });
}

function writeLaunchFiles(files: Launch['files']): void {
  for (const file of files) {
    mkdirSync(dirname(file.path), { recursive: true });
    // Replaced whole: a reader never sees half of a config, and nothing of an earlier attempt stays.
    const temporary = `${file.path}.${process.pid}.tmp`;
    writeFileSync(temporary, file.content, { mode: file.mode ?? 0o600 });
    renameSync(temporary, file.path);
  }
}

export function launchProcess(launch: Launch, options: LaunchOptions): SupervisedProcess {
  writeLaunchFiles(launch.files);
  mkdirSync(dirname(options.logPath), { recursive: true });
  const stamp = lineStamper(options);
  const log = createWriteStream(options.logPath, { flags: 'a' });
  let child: ChildProcess;
  try {
    child = spawn(launch.command, launch.args, {
      cwd: options.cwd,
      // PWD of the daemon names another directory; OpenCode 2 takes its project from PWD.
      env: { ...options.environment, ...launch.env, PWD: options.cwd },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    stamp(1);
    return failedLaunch(log, options, (error as Error).message);
  }
  const stdout = readOutput(child, log, options, stamp);
  const started = new Promise<boolean>((resolve) => {
    child.once('spawn', () => resolve(true));
    child.once('error', () => resolve(false));
  });
  const descendants = options.watchWriterTree ? watchDescendants(child.pid) : undefined;
  let confirmTreeExit: () => void;
  const treeExited = new Promise<void>((resolve) => {
    confirmTreeExit = resolve;
  });
  let killTimer: NodeJS.Timeout | null = null;
  let treeConfirmed = false;
  const poll = options.watchWriterTree
    ? setInterval(() => {
        void descendants?.sample().catch(() => undefined);
        if (processGroupGone(child.pid, options.processTreeContained)) {
          treeConfirmed = true;
          if (killTimer) clearTimeout(killTimer);
          confirmTreeExit();
          if (poll) clearInterval(poll);
        }
      }, 100)
    : null;
  poll?.unref();
  void descendants?.sample().catch(() => undefined);
  const stop = () => {
    if (treeConfirmed) return;
    if (child.exitCode === null && child.signalCode === null) signalGroup(child, 'SIGTERM');
    void descendants?.signal('SIGTERM');
    killTimer ??= setTimeout(() => {
      if (treeConfirmed) return;
      if (child.exitCode === null && child.signalCode === null) signalGroup(child, 'SIGKILL');
      void descendants?.signal('SIGKILL').finally(() => {
        if (!options.processTreeContained && poll) clearInterval(poll);
      });
    }, options.graceMs ?? STOP_GRACE_MS);
    killTimer.unref();
  };
  // CLI exit is not tree exit. Preserve escalation even when stdio closes immediately.
  if (options.watchWriterTree) child.once('exit', stop);
  const exited = exitOf({
    child,
    log,
    stdout,
    options,
    stamp,
    cleanup: () => {
      if (child.pid === undefined) {
        treeConfirmed = true;
        if (killTimer) clearTimeout(killTimer);
        if (poll) clearInterval(poll);
        confirmTreeExit();
      }
      if (!options.watchWriterTree && killTimer) clearTimeout(killTimer);
    },
  });
  return {
    pid: child.pid,
    started,
    treeExited,
    stop: observedStop(stop, options),
    exited,
  };
}

function observedStop(stop: () => void, options: LaunchOptions): () => void {
  return () => {
    options.onLifecycle?.('stop', 'point');
    stop();
  };
}
