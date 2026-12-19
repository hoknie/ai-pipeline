import type { Api } from '../../../../shared/api/api.ts';
import type { Connection } from '../../../../shared/api/stream.ts';
import type { GroupRow, RunView, SystemStepRow } from '../../../../shared/api/types.ts';
import type { RunLinkChoices } from '../../links/RunLinks.tsx';

export type GroupScreenProps = {
  /** Tab asked for by the address; null for the log. */
  tab?: string | null;
  onTab?: (tab: string) => void;
  /** Opens a group or a system step of the run (the resolver badge). */
  onSelectEntry?: (slug: string) => void;
  /** The run header is scrolled out of view: show the run title, statuses, duration and tokens in the header. */
  showUsage?: boolean;
  api: Api;
  runId: string;
  row: GroupRow | SystemStepRow;
  /** Open the last attempt of this step instead of the last attempt of the group. */
  openStep?: string | null;
  openAttempt?: number | null;
  receipt?: string;
  evidenceHref?: (step: string, attempt: number, receipt?: string) => string;
  connection?: Connection;
  /** Prefix of the keys of the drafts of this group: `<run>/<group>`. */
  draftKey: string;
  drafts: Record<string, string>;
  onDraft: (key: string, text: string) => void;
  onClearDrafts: (prefix: string) => void;
  onError: (message: string) => void;
  /** Show only the texts of the specialist in every log. */
  onlyReplies?: boolean;
  onOnlyReplies?: (value: boolean) => void;
  /** Whether delivery of the merged groups can be started now (for a failed delivery step). */
  deliverable?: boolean;
  onDeliver?: () => Promise<unknown>;
  /** The run of the group, for the `--force` delivery dialog. */
  run?: RunView;
  onForceDeliver?: () => Promise<unknown>;
  /** Targets of the links of the run: with them the «Links» tab exists. */
  linkChoices?: RunLinkChoices | undefined;
};
