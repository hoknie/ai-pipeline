import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { Api } from '../../api/api.ts';
import type { Connection } from '../../api/stream.ts';
import type { AccessMe } from '../../api/types.ts';
import { allows } from './access.ts';

/** What the user may do in a project, for turning buttons off. */
export interface Access {
  /** Whether the action is allowed; for an action with `author: self`, the author of the resource. */
  can: (action: string, author?: string | null) => boolean;
  /** The hint of a button that is off for the action; `undefined` when it is allowed. */
  hint: (action: string, author?: string | null) => string | undefined;
  retryRead?: () => void;
}

/** The rights of the user in a project (`null`: the shared level). */
export function useAccess(
  api: Pick<Api, 'accessMe'>,
  repository: string | null,
  live?: { connection: Connection | undefined },
): Access {
  const { t } = useTranslation();
  const connection = live?.connection;
  const [request, setRequest] = useState(0);
  const token = useMemo(
    () => ({ api, repository, connection, request }),
    [api, repository, connection, request],
  );
  const [loaded, setLoaded] = useState<{ token: typeof token; me: AccessMe | null } | null>(null);
  useEffect(() => {
    if (connection === 'reconnecting') return;
    let current = true;
    api.accessMe(repository).then(
      (view) => {
        if (current) setLoaded({ token, me: view });
      },
      () => {
        if (current) setLoaded({ token, me: null });
      },
    );
    return () => {
      current = false;
    };
  }, [api, repository, connection, token]);
  const me = loaded?.token === token ? loaded.me : null;
  const ready = live === undefined || me !== null;
  const failed = live !== undefined && loaded?.token === token && loaded.me === null;
  const can = useCallback(
    (action: string, author?: string | null) => ready && allows(me, action, author),
    [me, ready],
  );
  const hint = useCallback(
    (action: string, author?: string | null) =>
      failed
        ? t('access.readFailed')
        : can(action, author)
          ? undefined
          : t('access.noRight', { action }),
    [failed, can, t],
  );
  return { can, hint, ...(failed ? { retryRead: () => setRequest((n) => n + 1) } : {}) };
}
