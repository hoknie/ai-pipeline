import type { Command } from 'commander';
import type { ObservationsView } from '../../../../feature/runs/types/index.ts';
import { formatObservations } from '../../../format/observations/attempt.ts';
import { bind, call } from '../../context.ts';
import type { CliIo } from '../../io.ts';
import type { Style } from '../../../format/index.ts';

export function registerObservations(program: Command, io: CliIo, style: Style): void {
  const { context, output } = bind(io, style);
  program
    .command('observations')
    .description('Read measured attempt time, activity and evidence (no execution)')
    .argument('<run>')
    .requiredOption('--group <slug>', 'group of the attempt')
    .option('--attempt <seq>', 'exact attempt sequence')
    .option('--json', 'print JSON')
    .action(async (runId: string, options: { group: string; attempt?: string; json?: boolean }) => {
      const view = (await call(context(), 'run_observations', {
        runId,
        group: options.group,
        ...(options.attempt === undefined ? {} : { attempt: Number(options.attempt) }),
      })) as ObservationsView;
      output(options.json, formatObservations(view), view);
    });
}
