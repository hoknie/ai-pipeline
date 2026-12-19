import type { Command } from 'commander';
import type { ObservationsView } from '../../../../feature/runs/types/index.ts';
import { formatObservations } from '../../../format/observations/attempt.ts';
import { bind, call } from '../../context.ts';
import { examples } from '../../help.ts';
import type { CliIo } from '../../io.ts';
import type { Style } from '../../../format/index.ts';

export function registerObservations(program: Command, io: CliIo, style: Style): void {
  const { context, output } = bind(io, style);
  program
    .command('observations')
    .description('Read measured attempt time, activity and evidence (no execution)')
    .argument('<run>', 'run id')
    .requiredOption('--group <slug>', 'group to inspect (required)')
    .option('--step <id>', 'include the managed implementation view for this step')
    .option('--attempt <seq>', 'attempt number (default: latest in the group)')
    .option('--json', 'print JSON')
    .addHelpText(
      'after',
      examples(
        [
          'aip observations 0mh3k2ab1x9z --group login',
          'aip observations 0mh3k2ab1x9z --group login --attempt 3 --json',
        ],
        style,
      ),
    )
    .action(
      async (
        runId: string,
        options: { group: string; step?: string; attempt?: string; json?: boolean },
      ) => {
        const view = (await call(context(), 'run_observations', {
          runId,
          group: options.group,
          ...(options.step === undefined ? {} : { step: options.step }),
          ...(options.attempt === undefined ? {} : { attempt: Number(options.attempt) }),
        })) as ObservationsView;
        output(options.json, formatObservations(view), view);
      },
    );
}
