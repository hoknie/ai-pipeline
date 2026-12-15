import { Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { Api } from '../../../shared/api/api.ts';
import type { ArtifactView } from '../../../shared/api/types.ts';
import { formatBytes } from '../../../shared/lib/format.ts';
import { Button } from '../../../shared/ui/forms/button.tsx';
import { Markdown } from '../../../shared/ui/layout/Markdown.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../../shared/ui/overlays/dialog.tsx';

/** The biggest artifact the panel loads for a preview; bigger ones are only downloaded. */
export const ARTIFACT_PREVIEW_LIMIT = 1024 * 1024;

export interface PreviewProps {
  api: Api;
  runId: string;
  group: string;
  artifact: ArtifactView;
}

/** Text or image of the opened artifact, or why there is none. */
function Preview({ api, runId, group, artifact }: PreviewProps) {
  const { t, i18n } = useTranslation();
  const tooLarge = artifact.size > ARTIFACT_PREVIEW_LIMIT;
  const [state, setState] = useState<
    { id: string; text: string } | { id: string; error: string } | null
  >(null);
  useEffect(() => {
    if (tooLarge || artifact.preview === 'image') return;
    let stopped = false;
    api.artifactText(runId, group, artifact.id).then(
      (text) => !stopped && setState({ id: artifact.id, text }),
      (failure: Error) => !stopped && setState({ id: artifact.id, error: failure.message }),
    );
    return () => {
      stopped = true;
    };
  }, [
    api,
    runId,
    group,
    artifact.id,
    artifact.createdAt,
    artifact.size,
    artifact.preview,
    tooLarge,
  ]);
  if (tooLarge) {
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-sm text-muted-foreground">
          {t('runs.group.artifactTooLarge', {
            limit: formatBytes(ARTIFACT_PREVIEW_LIMIT, t, i18n.language),
          })}
        </p>
        <DownloadLink api={api} runId={runId} group={group} artifact={artifact} />
      </div>
    );
  }
  if (artifact.preview === 'image') {
    return <ImagePreview api={api} runId={runId} group={group} artifact={artifact} />;
  }
  if (state === null || state.id !== artifact.id) {
    return <p className="text-sm text-muted-foreground">{t('runs.group.artifactLoading')}</p>;
  }
  if ('error' in state) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {t('runs.group.artifactFailed', { message: state.error })}
      </p>
    );
  }
  return artifact.preview === 'markdown' ? (
    <Markdown text={state.text} />
  ) : (
    <pre className="overflow-x-auto font-mono text-xs whitespace-pre-wrap">{state.text}</pre>
  );
}

function DownloadLink({ api, runId, group, artifact }: PreviewProps) {
  const { t } = useTranslation();
  return (
    <Button variant="outline" size="sm" asChild>
      <a
        href={api.artifactUrl(runId, group, artifact.id)}
        download={artifact.fileName}
        aria-label={`${t('runs.group.artifactDownload')} ${artifact.fileName}`}
      >
        <Download />
        {t('runs.group.artifactDownload')}
      </a>
    </Button>
  );
}

function ImagePreview({ api, runId, group, artifact }: PreviewProps) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  return (
    <div className="min-w-0">
      {status === 'loading' ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('runs.group.artifactLoading')}
        </p>
      ) : null}
      {status === 'error' ? (
        <p role="alert" className="text-sm text-destructive">
          {t('runs.group.artifactImageFailed')}
        </p>
      ) : (
        <img
          src={api.artifactUrl(runId, group, artifact.id, true)}
          alt={artifact.title}
          className="mx-auto max-h-[65vh] max-w-full object-contain"
          onLoad={() => setStatus('ready')}
          onError={() => setStatus('error')}
        />
      )}
    </div>
  );
}

export function ArtifactDialog({
  revision,
  onClose,
  onReturnFocus,
  ...props
}: PreviewProps & {
  revision: number;
  onClose: () => void;
  onReturnFocus: () => void;
}) {
  const { artifact, runId, group } = props;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="min-w-0 max-w-5xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturnFocus();
        }}
      >
        <DialogHeader className="min-w-0 pr-6">
          <DialogTitle className="break-words">{artifact.title}</DialogTitle>
          <DialogDescription className="font-mono text-xs break-all">
            {artifact.fileName}
          </DialogDescription>
        </DialogHeader>
        <div className="flex">
          <DownloadLink {...props} />
        </div>
        <div className="min-w-0 overflow-x-auto">
          <Preview key={`${runId}/${group}/${artifact.id}/${revision}`} {...props} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
