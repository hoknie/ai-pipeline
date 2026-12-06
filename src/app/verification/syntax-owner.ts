import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFile, rename } from 'node:fs/promises';
import type { VerificationExecutionLease } from '../../feature/runs/ports/index.ts';
import type { VerificationExit } from '../../feature/runs/ports/index.ts';
import { syntaxGuardianProgram } from './syntax-program.ts';

export async function writeSyntaxJournal(path: string, id: string, owner: string, phase: string) {
  const temporary = `${path}.${owner}.daemon`;
  await writeFile(temporary, JSON.stringify({ v: 1, id, owner, phase }), { mode: 0o600 });
  await rename(temporary, path);
}

function syntaxJournalWriter(journal: string, id: string, owner: string) {
  let writes = Promise.resolve();
  return (phase: string) => {
    const write = writes.then(() => writeSyntaxJournal(journal, id, owner, phase));
    // Preserve ordering without letting a transient failure poison later cleanup.
    writes = write.catch(() => undefined);
    return write;
  };
}

function syntaxProtocol(child: ChildProcess, owner: string) {
  let closed = false;
  let actualExit: VerificationExit | undefined;
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  let resolveResult!: (exit: { exitCode: number; diagnostic: string }) => void;
  let rejectResult!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const result = new Promise<{ exitCode: number; diagnostic: string }>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  void ready.catch(() => undefined);
  void result.catch(() => undefined);
  const exited = new Promise<void>((resolve) => {
    const done = () => {
      closed = true;
      rejectReady(new Error('syntax guardian closed before registration'));
      rejectResult(new Error('syntax guardian exit was lost'));
      resolve();
    };
    child.once('exit', (exitCode, signal) => {
      actualExit = { exitCode, signal };
      done();
    });
    child.once('close', done);
  });
  child.once('error', () => {
    rejectReady(new Error('syntax guardian could not start'));
    rejectResult(new Error('syntax guardian could not start'));
  });
  child.on('message', (message: unknown) => {
    if (!message || typeof message !== 'object') return;
    const value = message as Record<string, unknown>;
    if (value.owner !== owner) return;
    if (value.kind === 'registered') resolveReady();
    if (value.kind === 'result') {
      const parsed = value.result as { exitCode?: unknown; diagnostic?: unknown } | null;
      if (
        !parsed ||
        ![0, 1].includes(parsed.exitCode as number) ||
        typeof parsed.diagnostic !== 'string' ||
        parsed.diagnostic.length > 4096
      ) {
        rejectResult(new Error('syntax parser did not produce a trustworthy result'));
      } else resolveResult({ exitCode: parsed.exitCode as number, diagnostic: parsed.diagnostic });
    }
  });
  return { ready, result, exited, closed: () => closed, actualExit: () => actualExit, rejectReady };
}

/** Only fixed trusted programs run here; arbitrary commands must not use this owner. */
export function syntaxOwner(
  journal: string,
  socket: string,
  id: string,
  source: Buffer,
  owner = randomUUID(),
) {
  const child = spawn(
    process.execPath,
    ['--experimental-vm-modules', '--no-warnings', '-e', syntaxGuardianProgram],
    { cwd: '/', env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
  );
  const protocol = syntaxProtocol(child, owner);
  let stopping: Promise<void> | undefined;
  const mark = syntaxJournalWriter(journal, id, owner);
  child.send(
    { kind: 'init', id, owner, journal, socket, source: source.toString('base64') },
    (error) => {
      if (error) protocol.rejectReady(new Error('syntax guardian initialization failed'));
    },
  );
  const stop = () => {
    stopping ??= (async () => {
      if (child.connected) child.disconnect();
      const timer = setTimeout(() => {
        if (!protocol.closed() && child.exitCode === null && child.signalCode === null)
          child.kill('SIGKILL');
      }, 1500);
      try {
        await protocol.exited;
        await mark('dead');
      } finally {
        clearTimeout(timer);
      }
    })().catch((error: unknown) => {
      // Physical exit remains proven; a later cleanup may retry durable death.
      stopping = undefined;
      throw error;
    });
    return stopping;
  };
  let started = false;
  const lease: VerificationExecutionLease = {
    async start(options): Promise<VerificationExit> {
      if (started || stopping || protocol.closed()) throw new Error('syntax ownership was revoked');
      started = true;
      await options.fence();
      options.signal.throwIfAborted();
      await mark('running');
      options.signal.throwIfAborted();
      if (stopping || protocol.closed() || !child.connected)
        throw new Error('syntax ownership was revoked');
      const abort = () => {
        void stop().catch(() => undefined);
      };
      options.signal.addEventListener('abort', abort, { once: true });
      try {
        options.signal.throwIfAborted();
        child.send({ kind: 'start' });
        const parsed = await protocol.result;
        if (parsed.diagnostic) await options.output('stderr', Buffer.from(parsed.diagnostic));
        await protocol.exited;
        const actualExit = protocol.actualExit();
        if (actualExit?.exitCode !== parsed.exitCode || actualExit.signal)
          throw new Error('syntax guardian exit did not match its parsing result');
        return actualExit;
      } finally {
        options.signal.removeEventListener('abort', abort);
      }
    },
    stop,
    async release() {
      if (!protocol.closed()) throw new Error('cannot release a live syntax guardian');
      source.fill(0);
      source = Buffer.alloc(0);
    },
  };
  return { ready: protocol.ready, lease, stop };
}
