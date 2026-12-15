import { existsSync } from 'node:fs';
import type { Launch } from '../../src/feature/agents/types/index.ts';
import type {
  LaunchOptions,
  SupervisedProcess,
} from '../../src/feature/agents/services/supervisor.ts';

export interface ControlledWriter {
  cwd: string;
  log: string;
  stopped: boolean;
  cliExited: boolean;
  allowExit(): void;
  proveExit(): Promise<void>;
}

export const writers: ControlledWriter[] = [];

/** Test supervisor: the real fake CLI has no children, and both exits are separately gated.
 * Never claim containment of a real runtime or infer it from an absent PID.
 * The opt-in environment marker belongs only to temporary acceptance daemons. */
export function controlledLaunch(
  native: (launch: Launch, options: LaunchOptions) => SupervisedProcess,
  launch: Launch,
  options: LaunchOptions,
): SupervisedProcess {
  if (!options.watchWriterTree || !options.environment.AIP_FAKE_CONTROLLED_TREE)
    return native(launch, options);
  const child = native(launch, { ...options, processTreeContained: false });
  let resolveProof!: () => void;
  let released = false;
  const treeExited = new Promise<void>((resolve) => {
    resolveProof = resolve;
  });
  const writer: ControlledWriter = {
    cwd: options.cwd,
    log: options.logPath,
    stopped: false,
    cliExited: false,
    allowExit() {
      released = true;
      if (writer.stopped) child.stop();
    },
    async proveExit() {
      writer.stopped = true;
      writer.allowExit();
      await child.exited;
      // This fixture deliberately permits no action.child/stubbornChild. The only
      // executable is our gated fake, and its exit precedes the external proof.
      resolveProof();
      clearInterval(poll);
    },
  };
  writers.push(writer);
  const exited = child.exited.then((exit) => {
    writer.cliExited = true;
    return { ...exit, treeExited: false };
  });
  const poll = setInterval(() => {
    if (existsSync(`${options.logPath}.allow-exit`)) writer.allowExit();
    if (existsSync(`${options.logPath}.prove-exit`)) void writer.proveExit();
    if (writer.cliExited && existsSync(`${options.logPath}.prove-exit`)) clearInterval(poll);
  }, 20);
  poll.unref();
  return {
    pid: child.pid,
    started: child.started,
    exited,
    treeExited,
    stop() {
      writer.stopped = true;
      if (released) child.stop();
    },
  };
}
