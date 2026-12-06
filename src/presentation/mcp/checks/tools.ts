import { WORKER_TOOLS } from '../../../feature/agents/types/index.ts';
import {
  checkRequestSchema,
  checkStatusSchema,
  checkReadOutputSchema,
} from '../../ipc/contract/checks/checks.ts';
import { attempt } from '../tools.ts';
import type { WorkerKit } from '../worker-tools.ts';

/** Strict objects are passed intact to the SDK: raw shapes would strip foreign keys. */
export function registerChecks({ options, server }: WorkerKit): void {
  server.registerTool(
    WORKER_TOOLS.checkRequest,
    {
      title: 'Request an approved managed check',
      description:
        'Request only a checkId from the frozen catalog; argv, cwd, environment and scope are daemon-owned. Identical inputs return the same running or terminal receiptId without starting another process. After an error read swarm_check_status and both saved output streams, not another request. After an edit request the current check again. Without an edit use rerun:{previousId,reason} only for a deliberate, separately budgeted repeat. Unsupported runtime or legacy snapshot returns a capability gap: the previous legacy shell path produces no receipts and cannot satisfy or downgrade a managed gate.',
      inputSchema: checkRequestSchema,
    },
    (params) =>
      attempt(async () =>
        JSON.stringify(
          await options.send('worker_check_request', { ...params, token: options.token }),
        ),
      ),
  );
  server.registerTool(
    WORKER_TOOLS.checkStatus,
    {
      title: 'Read managed check status',
      description:
        'Read outcome separately from freshness, observed exit code, loss reasons, bounded redacted summary and outputAvailable. Running or not-yet-published output means wait and poll status, never rerun for output. A historical passed result is not proof of a fresh final gate. Every call reauthorizes this attempt token; it never starts a process.',
      inputSchema: checkStatusSchema,
    },
    (params) =>
      attempt(async () =>
        JSON.stringify(
          await options.send('worker_check_status', { ...params, token: options.token }),
        ),
      ),
  );
  server.registerTool(
    WORKER_TOOLS.checkReadOutput,
    {
      title: 'Read a page of saved managed check output',
      description:
        'Read saved stdout or stderr by receiptId and byte offset. Decode base64 bytes and continue at nextOffset until eof; read each stream independently. Repeating a page is safe, consumes no check budget and starts no process. limit is 1..65536 bytes. Until outputAvailable, poll status instead. complete/losses describe retained output, not a successful or fresh check. No paths, log writer or execution controls are exposed.',
      inputSchema: checkReadOutputSchema,
    },
    (params) =>
      attempt(async () =>
        JSON.stringify(
          await options.send('worker_check_read_output', { ...params, token: options.token }),
        ),
      ),
  );
}
