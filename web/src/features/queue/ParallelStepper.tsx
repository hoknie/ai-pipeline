import { useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { Api } from '../../shared/api/api.ts';
import type { QueueView } from '../../shared/api/types.ts';

import { Button } from '../../shared/ui/forms/button.tsx';
import { Input } from '../../shared/ui/forms/input.tsx';
import { Label } from '../../shared/ui/forms/label.tsx';

export const PARALLEL_MAX = 20;

/** The number in the field, or null when it is not an integer from 1 to 20. */
export function parseParallel(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const value = Number(text);
  return value >= 1 && value <= PARALLEL_MAX ? value : null;
}

/** The value of the stepper: changes show at once, one request at a time, the last value wins. */
export function useParallelValue(
  api: Api,
  queue: QueueView,
  onQueue: (queue: QueueView) => void,
  onError: (message: string) => void,
) {
  const [text, setText] = useState<string | null>(null);
  const [local, setLocal] = useState<number | null>(null);
  const flight = useRef(false);
  const wanted = useRef(queue.parallel);
  const server = useRef(queue.parallel);
  server.current = queue.parallel;

  const shown = local ?? queue.parallel;

  const push = async () => {
    if (flight.current) return;
    flight.current = true;
    try {
      let sent: number;
      let view: QueueView;
      do {
        sent = wanted.current;
        view = await api.queueSettings({ parallel: sent });
      } while (wanted.current !== sent);
      onQueue(view);
      setLocal(null);
    } catch (error) {
      wanted.current = server.current;
      setLocal(null);
      onError((error as Error).message);
    } finally {
      flight.current = false;
    }
  };

  const change = (value: number) => {
    setText(null);
    if (value === shown && local === null) return;
    wanted.current = value;
    setLocal(value);
    void push();
  };
  const fieldText = text ?? String(shown);
  const parsed = parseParallel(fieldText);
  const commit = () => {
    if (parsed !== null) change(parsed);
  };
  return { shown, change, fieldText, setText, parsed, commit };
}

type StepperProps = {
  id?: string;
  layout?: 'dialog' | 'inline';
  value: ReturnType<typeof useParallelValue>;
};

function StepperLabel({ id, layout }: { id: string; layout: StepperProps['layout'] }) {
  const { t } = useTranslation();
  const label = <Label htmlFor={id}>{t('queue.parallel')}</Label>;
  if (layout !== 'dialog') return label;
  return (
    <div className="mr-auto grid gap-1.5">
      {label}
      <span id={id + '-hint'} className="text-xs text-muted-foreground">
        {t('queue.parallelTasks', { max: PARALLEL_MAX })}
      </span>
    </div>
  );
}

/** The controls dialog and the per-project overview use the same limits and save behaviour. */
export function ParallelStepper({ value, layout = 'inline', id = 'queue-parallel' }: StepperProps) {
  const { t } = useTranslation();
  const { shown, change, fieldText, setText, parsed, commit } = value;
  const invalid = parsed === null;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <StepperLabel id={id} layout={layout} />
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t('queue.parallelDecrease')}
            disabled={shown <= 1}
            onClick={() => change(shown - 1)}
          >
            <Minus aria-hidden />
          </Button>
          <Input
            id={id}
            type="text"
            inputMode="numeric"
            className="w-16 text-center"
            value={fieldText}
            aria-invalid={invalid}
            aria-describedby={layout === 'dialog' ? id + '-hint' : undefined}
            onChange={(event) => setText(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commit();
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t('queue.parallelIncrease')}
            disabled={shown >= PARALLEL_MAX}
            onClick={() => change(shown + 1)}
          >
            <Plus aria-hidden />
          </Button>
        </div>
      </div>
      {invalid ? (
        <span className="text-sm text-destructive">
          {t('queue.parallelRange', { max: PARALLEL_MAX })}
        </span>
      ) : null}
    </>
  );
}
