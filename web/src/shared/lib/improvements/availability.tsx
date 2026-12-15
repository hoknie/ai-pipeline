import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { Api } from '../../api/api.ts';
import { improvementAvailability } from '../../api/live/improvementAvailability.ts';

export interface ImprovementAvailabilityState {
  status: 'loading' | 'enabled' | 'disabled' | 'error';
  retry: () => void;
}

const closed: ImprovementAvailabilityState = { status: 'loading', retry: () => undefined };
export const ImprovementAvailabilityContext = createContext(closed);
export const useImprovementAvailability = () => useContext(ImprovementAvailabilityContext);

/** Only a fresh, literal daemon boolean opens the experiment. Never infer it from policy. */
export function ImprovementAvailabilityProvider({
  api,
  children,
}: {
  api: Pick<Api, 'daemonStatus'>;
  children: ReactNode;
}) {
  useSyncExternalStore(improvementAvailability.subscribe, improvementAvailability.snapshot);
  const [attempt, setAttempt] = useState(0);
  const session = improvementAvailability.session;
  const [read, setRead] = useState({ session: -1, attempt: -1, status: closed.status });
  useEffect(() => {
    let active = true;
    let pending = false;
    const current = () => active && improvementAvailability.session === session;
    const refresh = async () => {
      if (!current() || !improvementAvailability.readable || pending) return;
      // Coalesce ticks, not replies: a slow denial must still close the current session.
      pending = true;
      try {
        const answer = await api.daemonStatus();
        if (current())
          setRead({
            session,
            attempt,
            status: answer?.improvementsEnabled === true ? 'enabled' : 'disabled',
          });
      } catch {
        if (current()) setRead({ session, attempt, status: 'error' });
      } finally {
        pending = false;
      }
    };
    const unsubscribe = improvementAvailability.subscribe(() => void refresh());
    void refresh();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api, session, attempt]);
  const status = read.session === session && read.attempt === attempt ? read.status : 'loading';
  return (
    <ImprovementAvailabilityContext.Provider
      value={{ status, retry: () => setAttempt((value) => value + 1) }}
    >
      {children}
    </ImprovementAvailabilityContext.Provider>
  );
}
