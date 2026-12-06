import { connect } from 'node:net';
import { readFile, stat } from 'node:fs/promises';
import { rejected } from '../../platform/errors/index.ts';

/** Authenticate the receipt-scoped live owner, never a saved PID. A running owner's
 * missing socket is safe only because it binds before authorization and unlinks
 * strictly after its sole parser thread has physically exited. */
export async function reconcileSyntaxOwner(journal: string, socket: string, id: string) {
  let value: Record<string, unknown>;
  try {
    if ((await stat(journal)).size > 1024) throw new Error('invalid owner record');
    value = JSON.parse(await readFile(journal, 'utf8')) as Record<string, unknown>;
    if (
      value?.v !== 1 ||
      value.id !== id ||
      typeof value.owner !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(value.owner) ||
      !['registered', 'running', 'dead'].includes(String(value.phase))
    )
      throw new Error('unknown owner identity');
  } catch (error) {
    // Registration writes this receipt-scoped journal before spawning even the
    // fixed guardian. A crash between reserve and register therefore proves no
    // start, rather than leaving a permanently unrecoverable durable intent.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw rejected('managed syntax recovery gap: physical ownership is unknown');
  }
  await new Promise<void>((resolve, reject) => {
    const client = connect(socket);
    const timer = setTimeout(() => {
      client.destroy();
      reject(rejected('managed syntax recovery gap: owner cleanup timed out'));
    }, 2500);
    let input = '';
    let acknowledged = false;
    client.once('connect', () =>
      client.write(JSON.stringify({ kind: 'stop', owner: value.owner }) + '\n'),
    );
    client.on('data', (chunk) => {
      input += chunk.toString('utf8');
      if (input.length > 1024) client.destroy(new Error('invalid owner acknowledgement'));
      if (!input.includes('\n')) return;
      try {
        const ack = JSON.parse(input.trim()) as Record<string, unknown>;
        acknowledged = ack.kind === 'dead' && ack.owner === value.owner;
      } catch {
        acknowledged = false;
      }
    });
    client.once('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      // ENOENT is an unlinked socket, not merely a refused connection to a stale
      // pathname. Only the former follows the guardian's worker-exit protocol.
      if (error.code === 'ENOENT' || (value.phase === 'dead' && error.code === 'ECONNREFUSED'))
        resolve();
      else reject(rejected('managed syntax recovery gap: owner exit is unconfirmed'));
    });
    client.once('close', () => {
      clearTimeout(timer);
      if (acknowledged) resolve();
      else reject(rejected('managed syntax recovery gap: cleanup acknowledgement was lost'));
    });
  });
}
