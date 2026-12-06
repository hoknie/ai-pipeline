/** Fixed trusted supervisor and fixed parsing worker. Source text is passed only as
 * data to SourceTextModule's constructor: no linking, evaluation, imports or hooks.
 * Neither program can create arbitrary descendants, even for malicious source. */
export const syntaxGuardianProgram = String.raw`
const { Worker } = require('node:worker_threads');
const { writeFileSync, renameSync, unlinkSync } = require('node:fs');
const { createServer } = require('node:net');
const workerProgram = ${JSON.stringify(String.raw`
  const { parentPort, workerData } = require('node:worker_threads');
  const { SourceTextModule } = require('node:vm');
  try {
    new SourceTextModule(Buffer.from(workerData, 'base64').toString('utf8'), { identifier: 'aip:module' });
    parentPort.postMessage({ exitCode: 0, diagnostic: '' });
  } catch (error) {
    parentPort.postMessage({ exitCode: 1, diagnostic: String(error.name) + ': ' + String(error.message).slice(0, 2048) + '\n' });
  }
`)};
let init;
let worker;
let stopping = false;
let started = false;
let server;
let bound = false;
const clients = new Set();
const send = (message) => { if (process.connected) process.send(message); };
async function stop(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  // The worker is a thread of this process, not an escapable descendant. Even an
  // abnormal process exit kills it; the timer bounds a stuck terminate handshake.
  const hard = setTimeout(() => process.exit(137), 1000);
  if (worker) await worker.terminate();
  // The control socket is unlinked only AFTER the parser thread is physically dead.
  if (bound) { try { unlinkSync(init.socket); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  if (init) {
    const temporary = init.journal + '.' + init.owner;
    writeFileSync(temporary, JSON.stringify({ v: 1, id: init.id, owner: init.owner, phase: 'dead' }), { mode: 0o600 });
    renameSync(temporary, init.journal);
  }
  for (const client of clients) client.end(JSON.stringify({ kind: 'dead', owner: init.owner }) + '\n');
  if (server) server.close();
  clearTimeout(hard);
  setImmediate(() => process.exit(exitCode));
}
process.on('disconnect', () => { void stop(); });
process.on('SIGTERM', () => { void stop(); });
process.on('message', (message) => {
  if (stopping || !message || typeof message !== 'object') return;
  if (!init) {
    if (message.kind !== 'init' || typeof message.source !== 'string' || message.source.length > 350000 ||
        typeof message.id !== 'string' || typeof message.owner !== 'string' || typeof message.journal !== 'string' ||
        typeof message.socket !== 'string') process.exit(2);
    init = message;
    server = createServer((client) => {
      clients.add(client);
      client.on('error', () => {});
      client.on('close', () => clients.delete(client));
      let input = '';
      client.on('data', (chunk) => {
        input += chunk.toString('utf8');
        if (input.length > 1024) { client.destroy(); return; }
        if (!input.includes('\n')) return;
        try {
          const request = JSON.parse(input.trim());
          if (request.kind === 'stop' && request.owner === init.owner) void stop();
          else client.destroy();
        } catch { client.destroy(); }
      });
    });
    server.on('error', () => { void stop(2); });
    server.listen(init.socket, () => {
      bound = true;
      if (stopping || !process.connected) { void stop(); return; }
      send({ kind: 'registered', owner: init.owner });
    });
    return;
  }
  if (message.kind === 'stop') { void stop(); return; }
  if (message.kind !== 'start' || started) return;
  started = true;
  worker = new Worker(workerProgram, {
    eval: true, workerData: init.source, env: {},
    resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
  });
  let result;
  worker.once('message', (value) => { result = value; });
  worker.once('error', () => { result = undefined; });
  worker.once('exit', (code) => {
    if (!stopping) {
      const parsed = code === 0 ? result : null;
      if (process.connected) process.send({ kind: 'result', owner: init.owner, result: parsed }, () => { void stop(parsed ? parsed.exitCode : 2); });
      else void stop(2);
    }
  });
});
`;
