import { fork } from 'node:child_process';

// Fixed cooperative test program only. It is not an arbitrary-command sandbox.
const mode = process.argv[2];
const file = new URL(import.meta.url);
const send = (value: unknown) => {
  if (process.connected) process.send?.(value);
};

if (mode === 'descendant') {
  const timer = setInterval(() => {}, 1000);
  const exit = () => {
    clearInterval(timer);
    process.exit(0);
  };
  process.on('disconnect', exit);
  process.on('message', (message) => {
    if (message === 'stop') exit();
  });
  send({ kind: 'descendant-ready', pid: process.pid });
} else if (mode === 'supervisor') {
  let child: ReturnType<typeof fork> | undefined;
  let stopping = false;
  let escalation: ReturnType<typeof setTimeout> | undefined;
  const done = () => {
    if (escalation) clearTimeout(escalation);
    send({ kind: 'dead', identity: process.argv[3] });
    if (process.connected) process.disconnect();
  };
  const stop = () => {
    if (stopping) return;
    stopping = true;
    if (!child) {
      done();
      return;
    }
    if (child.connected) child.send('stop');
    escalation = setTimeout(() => child?.kill('SIGKILL'), 200);
  };
  process.on('disconnect', stop);
  process.on('message', (message) => {
    if (message === 'stop') {
      stop();
      return;
    }
    if (message !== 'start' || stopping || child) return;
    child = fork(file, ['descendant'], { env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    child.on('message', (value) => {
      const ready = value as { kind: string; pid: number };
      if (ready.kind === 'descendant-ready') send({ kind: 'started', pid: ready.pid });
    });
    child.on('exit', done);
  });
  send({ kind: 'registered', identity: process.argv[3], pid: process.pid });
} else if (mode === 'daemon') {
  // Killing this owner abruptly closes the supervisor's IPC pipe, like daemon loss.
  const supervisor = fork(file, ['supervisor', process.argv[3]!], {
    env: {},
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  supervisor.on('message', send);
  process.on('message', (value) => {
    if (supervisor.connected && typeof value === 'string') supervisor.send(value);
  });
  process.on('disconnect', () => {
    if (supervisor.connected) supervisor.disconnect();
  });
  supervisor.on('exit', () => {
    if (process.connected) process.disconnect();
  });
} else {
  throw new Error('unknown fixed verification-owner fixture mode');
}
