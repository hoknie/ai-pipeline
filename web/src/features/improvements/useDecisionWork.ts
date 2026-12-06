import { useCallback, useRef, useState } from 'react';

/** Target loads supersede previous work; mutations remain protected against double clicks. */
export function useDecisionWork() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const locked = useRef(false);
  const run = useCallback(
    async (work: (current: () => boolean) => Promise<void>, replace = false) => {
      if (locked.current && !replace) return;
      const version = ++generation.current;
      const current = () => generation.current === version;
      locked.current = true;
      setBusy(true);
      setError('');
      try {
        await work(current);
      } catch (failure) {
        if (current()) setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        if (current()) {
          locked.current = false;
          setBusy(false);
        }
      }
    },
    [],
  );
  return { error, busy, run };
}
