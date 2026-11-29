import { useEffect, useState } from 'react';
import type { Api } from '../../../../shared/api/api.ts';

/** Load the local catalog once; ignore answers from a previous project. */
export function useBranchOptions(api: Api | undefined, repository: string | null) {
  const [results, setResults] = useState<string[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    setResults(null);
    setError(false);
    if (!api || !repository) return;
    api
      .forRepository(repository)
      .branches('')
      .then(
        (names) => {
          if (active) setResults(names);
        },
        () => {
          if (active) setError(true);
        },
      );
    return () => {
      active = false;
    };
  }, [api, repository]);
  return { results, error };
}
