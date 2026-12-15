import { Download, Eye } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { Api } from '../../../shared/api/api.ts';
import { dateTime, formatBytes, when } from '../../../shared/lib/format.ts';
import type { ArtifactView } from '../../../shared/api/types.ts';
import { Button } from '../../../shared/ui/forms/button.tsx';
import { Empty } from '../../../shared/ui/feedback/empty.tsx';
import { ArtifactDialog, type PreviewProps } from './ArtifactPreview.tsx';

const head = 'px-2 py-1.5 font-medium';

function ArtifactsHead() {
  const { t } = useTranslation();
  return (
    <thead className="border-b text-muted-foreground">
      <tr>
        <th className={head}>{t('runs.group.artifactStep')}</th>
        <th className={head}>{t('runs.group.artifactTitle')}</th>
        <th className={head}>{t('runs.group.artifactFile')}</th>
        <th className={head}>{t('runs.group.artifactCreated')}</th>
        <th className={`${head} text-right`}>{t('runs.group.artifactSize')}</th>
        <th className={head}>
          <span className="sr-only">{t('runs.group.artifactOpen')}</span>
        </th>
      </tr>
    </thead>
  );
}

function ArtifactRow(
  props: PreviewProps & {
    now: number;
    opened: string | null;
    onOpen: (id: string | null) => void;
  },
) {
  const { api, runId, group, artifact, now, opened, onOpen } = props;
  const { t, i18n } = useTranslation();
  return (
    <tr className="border-b last:border-0 hover:bg-muted/50">
      <td className="px-2 py-1.5" title={`${artifact.step} · ${artifact.specialist}`}>
        {artifact.stepName} · #{artifact.seq}
      </td>
      <td className="px-2 py-1.5">{artifact.title}</td>
      <td className="px-2 py-1.5">
        <code className="rounded bg-muted px-1 font-mono text-xs">{artifact.fileName}</code>
      </td>
      <td className="px-2 py-1.5 whitespace-nowrap">
        <time
          dateTime={new Date(artifact.createdAt).toISOString()}
          title={dateTime(artifact.createdAt, i18n.language)}
        >
          {when(artifact.createdAt, now, i18n.language)}
        </time>
      </td>
      <td className="px-2 py-1.5 text-right whitespace-nowrap tabular-nums">
        {formatBytes(artifact.size, t, i18n.language)}
      </td>
      <td className="px-2 py-1.5">
        <div className="flex justify-end gap-1">
          {artifact.preview !== null ? (
            <Button
              variant="ghost"
              size="sm"
              aria-label={`${t('runs.group.artifactOpen')} ${artifact.fileName}`}
              onClick={() => onOpen(artifact.id === opened ? null : artifact.id)}
            >
              <Eye />
              {t('runs.group.artifactOpen')}
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" asChild>
            <a
              href={api.artifactUrl(runId, group, artifact.id)}
              download={artifact.fileName}
              aria-label={`${t('runs.group.artifactDownload')} ${artifact.fileName}`}
            >
              <Download />
              {t('runs.group.artifactDownload')}
            </a>
          </Button>
        </div>
      </td>
    </tr>
  );
}

/** The artifacts of the group, loaded again when their number or revision changes. */
function useGroupArtifacts(args: {
  api: Api;
  runId: string;
  group: string;
  count: number;
  revision: number;
  onError: (message: string) => void;
}) {
  const { api, runId, group, count, revision, onError } = args;
  const [result, setResult] = useState<{
    runId: string;
    group: string;
    artifacts: ArtifactView[];
  } | null>(null);
  useEffect(() => {
    let stopped = false;
    api.groupArtifacts(runId, group).then(
      (artifacts) => !stopped && setResult({ runId, group, artifacts }),
      (failure: Error) => !stopped && onError(failure.message),
    );
    return () => {
      stopped = true;
    };
  }, [api, runId, group, count, revision, onError]);
  return result?.runId === runId && result.group === group ? result.artifacts : null;
}

export function ArtifactsTab({
  api,
  runId,
  group,
  count,
  revision,
  onError,
}: {
  api: Api;
  runId: string;
  group: string;
  /** Number of artifacts of the group in the row; a change reloads the list. */
  count: number;
  /** Changes when an artifact is replaced; reloads the list. */
  revision: number;
  onError: (message: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const artifacts = useGroupArtifacts({ api, runId, group, count, revision, onError });
  const [opened, setOpened] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => setOpened(null), [runId, group]);

  if (artifacts === null) {
    return <p className="text-sm text-muted-foreground">{t('runs.group.artifactLoading')}</p>;
  }
  if (artifacts.length === 0) {
    return <Empty title={t('runs.group.artifacts')}>{t('runs.group.artifactsEmpty')}</Empty>;
  }
  const now = Date.now();
  const current = artifacts.find((artifact) => artifact.id === opened) ?? null;
  return (
    <div className="flex flex-col gap-3">
      <table aria-label={t('runs.group.artifactsList')} className="w-full text-left text-sm">
        <ArtifactsHead />
        <tbody>
          {artifacts.map((artifact) => (
            <ArtifactRow
              key={artifact.id}
              api={api}
              runId={runId}
              group={group}
              artifact={artifact}
              now={now}
              opened={opened}
              onOpen={(id) => {
                opener.current = document.activeElement as HTMLElement | null;
                setOpened(id);
              }}
            />
          ))}
        </tbody>
      </table>
      {current ? (
        <ArtifactDialog
          api={api}
          runId={runId}
          group={group}
          artifact={current}
          revision={revision}
          onClose={() => setOpened(null)}
          onReturnFocus={() => opener.current?.focus()}
        />
      ) : null}
    </div>
  );
}
