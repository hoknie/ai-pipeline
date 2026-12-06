import { useCallback, useEffect, useRef, useState } from 'react';
import { improvementUpdates } from '../../../shared/api/live/improvements.ts';

/** Keep confirmed data during refresh, but never show a previous scope's data. */
export function useResearchRead<T>(key: string, load: () => Promise<T>) {
  const loader = useRef(load);
  loader.current = load;
  const current = useRef<{
    key: string;
    active: boolean;
    next?: Promise<boolean>;
    request?: Promise<boolean>;
  }>({ key, active: true });
  if (current.current.key !== key) current.current = { key, active: true };
  const [read, setRead] = useState<{ key: string; data?: T; error?: string; loading: boolean }>({
    key,
    loading: true,
  });
  const refresh = useCallback(
    function readAgain(): Promise<boolean> {
      const session = current.current;
      if (!session.active || session.key !== key) return Promise.resolve(false);
      if (session.request) {
        // A caller awaiting refresh needs a read started AFTER its invalidation,
        // not an older in-flight snapshot (notably after commands and conflicts).
        session.next ??= session.request.then(() => {
          session.next = undefined;
          return readAgain();
        });
        return session.next;
      }
      const valid = () => session.active && current.current === session;
      setRead((old) => ({ ...(old.key === key ? old : { key }), loading: true }));
      session.request = (async () => {
        try {
          const data = await loader.current();
          if (!valid()) return false;
          setRead({ key, data, loading: false });
          return true;
        } catch (error) {
          // A failed authorized read cannot keep protected data/actions on screen.
          if (valid())
            setRead({
              key,
              error: String(error instanceof Error ? error.message : error),
              loading: false,
            });
          return false;
        } finally {
          session.request = undefined;
        }
      })();
      return session.request;
    },
    [key],
  );
  useEffect(() => {
    const session = current.current;
    session.active = true;
    void refresh();
    const stop = improvementUpdates.subscribe(() => void refresh());
    // The same scoped read also covers older daemons without an improvement event.
    const timer = setInterval(() => void refresh(), 10000);
    return () => {
      session.active = false;
      stop();
      clearInterval(timer);
    };
  }, [refresh]);
  return {
    data: read.key === key ? read.data : undefined,
    error: read.key === key ? read.error : undefined,
    loading: read.key !== key || read.loading,
    refresh,
  };
}
