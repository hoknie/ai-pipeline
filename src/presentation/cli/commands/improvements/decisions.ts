import type { Command } from 'commander';
import { repositoryArgument } from '../../../ipc/client/index.ts';

interface Options {
  project?: string;
  expectedRevision?: string;
  previewDigest?: string;
  requestId?: string;
  reason?: string;
}

/** CLI initiates the independent panel confirmation; it has no approve/actor/session option. */
export function registerImprovementDecisions(
  root: Command,
  cwd: string,
  send: (method: string, params: Record<string, unknown>) => Promise<void>,
  examples: (lines: string[]) => string,
): void {
  for (const operation of ['preview', 'history'] as const) {
    root
      .command(`${operation} <proposal-id>`)
      .description(`Read the decision ${operation} without changing configuration`)
      .option('-p, --project <path>', 'project path or slug')
      .addHelpText('after', examples([`aip improvements ${operation} proposal-id --project .`]))
      .action(async (proposalId: string, options: Options) =>
        send(`improvement_decision_${operation}`, {
          repository: repositoryArgument(options.project ?? cwd, cwd),
          proposalId,
        }),
      );
  }
  for (const action of ['accept', 'reject', 'rollback', 'reset'] as const) {
    const command = root
      .command(`${action} <id>`)
      .description(`Request ${action}; confirm the exact change in the signed-in panel`)
      .option('-p, --project <path>', 'project path or slug')
      .requiredOption('--expected-revision <revision>', 'revision from preview')
      .requiredOption('--preview-digest <digest>', 'digest from preview')
      .requiredOption('--request-id <id>', 'stable id for receipt replay')
      .addHelpText(
        'after',
        examples([
          `aip improvements ${action} id --expected-revision 1 --preview-digest digest --request-id request-id --project .`,
        ]),
      );
    if (action === 'reject') command.option('--reason <text>', 'optional rejection reason');
    command.action(async (id: string, options: Options) =>
      send('improvement_decision_request', {
        action,
        repository: repositoryArgument(options.project ?? cwd, cwd),
        ...(action === 'accept' || action === 'reject' ? { proposalId: id } : { decisionId: id }),
        expectedRevision: Number(options.expectedRevision),
        previewDigest: options.previewDigest,
        requestId: options.requestId,
        ...(options.reason === undefined ? {} : { reason: options.reason }),
      }),
    );
  }
}
