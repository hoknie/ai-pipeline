import type { ImprovementMode } from '../../../../../src/feature/swarm-config/types/index.ts';
import { Button } from '../../../shared/ui/forms/button.tsx';
import type { improvementLabels } from './labels.ts';
import type { useImprovementSettings } from './useImprovementSettings.ts';

export function PolicyForm({
  model,
  text,
}: {
  model: ReturnType<typeof useImprovementSettings>;
  text: (typeof improvementLabels)[keyof typeof improvementLabels];
}) {
  const { consent, setConsent, mode, setMode, fields, setFields, busy, saved, dirty, save } = model;
  return (
    <>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={consent}
          disabled={busy}
          onChange={(event) => {
            setConsent(event.target.checked);
            if (event.target.checked && mode === 'off') setMode('proposals');
            dirty();
          }}
        />
        {text.consent}
      </label>
      <label className="flex flex-col gap-1">
        {text.mode}
        <select
          value={consent ? mode : 'off'}
          disabled={busy || !consent}
          onChange={(event) => {
            setMode(event.target.value as ImprovementMode);
            dirty();
          }}
        >
          <option value="off">{text.off}</option>
          <option value="proposals">{text.proposals}</option>
          <option value="automatic_probes">{text.automatic_probes}</option>
        </select>
      </label>
      <label className="flex flex-col gap-1">
        {text.advanced}
        <textarea
          className="min-h-48 rounded border p-2 font-mono text-sm"
          value={fields}
          disabled={busy}
          onChange={(event) => {
            setFields(event.target.value);
            dirty();
          }}
        />
      </label>
      <p className="text-sm text-muted-foreground">{text.advancedHelp}</p>
      <Button disabled={busy} onClick={() => void save()}>
        {text.save}
      </Button>
      {saved ? <p role="status">{text.saved}</p> : null}
    </>
  );
}
