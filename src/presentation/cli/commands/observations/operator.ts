import type { VerificationLogPage } from '../../../../feature/runs/types/index.ts';
import { checkOutputParams, operatorParams } from '../../../ipc/contract/index.ts';
import { formatCheckPage } from '../../../format/observations/managed.ts';
import { call } from '../../context.ts';
import type { RunKit } from '../run.ts';

export function addOperator({ run, context, output, examples }: RunKit): void {
  run
    .command('operator')
    .description('Act on the confirmed revision of a managed implementation step')
    .argument('<id>', 'run ID')
    .argument('<action>', 'pause, continue, cancel, rerun or strategy')
    .requiredOption('--group <slug>')
    .requiredOption('--step <id>')
    .requiredOption('--expected-revision <revision>')
    .requiredOption('--key <id>', 'stable intent key; reuse only with identical parameters')
    .option('--previous-receipt <id>', 'required for rerun')
    .option('--parent-revision <revision>', 'required for strategy')
    .option('--reason <text>', 'required for rerun and strategy')
    .option('--json')
    .addHelpText(
      'after',
      examples([
        'aip run operator 0mh3k2ab1x9z pause --group login --step code --expected-revision 7 --key pause-7',
      ]),
    )
    .action(async (runId: string, action: string, { json, expectedRevision, ...options }) => {
      const params = operatorParams.parse({
        runId,
        action,
        ...options,
        expectedRevision: /^\d+$/.test(expectedRevision) ? Number(expectedRevision) : NaN,
      });
      const data = await call(context(), 'run_operator', params);
      output(json, 'Operation confirmed. Read observations again for current state.', data);
    });
}

export function addSavedOutput({ run, context, output, examples }: RunKit): void {
  run
    .command('check-output')
    .description('Read a byte page of saved stdout or stderr without running a check')
    .argument('<id>', 'run ID')
    .argument('<ref>', 'receipt ID')
    .requiredOption('--group <slug>')
    .requiredOption('--step <id>')
    .requiredOption('--attempt <seq>')
    .requiredOption('--stream <stdout|stderr>')
    .option('--offset <bytes>', 'start at previous nextOffset', '0')
    .option('--limit <bytes>', 'maximum page size', '65536')
    .option('--json', 'retain lossless base64 bytes (recommended across UTF-8 boundaries)')
    .addHelpText(
      'after',
      examples([
        'aip run check-output 0mh3k2ab1x9z receipt-1 --group login --step code --attempt 3 --stream stdout',
      ]),
    )
    .action(async (runId: string, receiptId: string, options) => {
      const params = checkOutputParams.parse({
        runId,
        group: options.group,
        step: options.step,
        attempt: Number(options.attempt),
        receiptId,
        stream: options.stream,
        offset: Number(options.offset),
        limit: Number(options.limit),
      });
      const page = (await call(context(), 'run_check_output', params)) as VerificationLogPage;
      output(options.json, formatCheckPage(page), page);
    });
}
