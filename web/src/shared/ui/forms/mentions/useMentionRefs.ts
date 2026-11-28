import { useEffect, useState } from 'react';
import type { TaskMentionSupport, TaskReference } from '../../../lib/markdown/mentions/types.ts';

export function useMentionRefs(keys: string[], support: TaskMentionSupport | null) {
  const signature = JSON.stringify(keys);
  const [result, setResult] = useState<{
    signature: string;
    support: TaskMentionSupport;
    refs: TaskReference[];
  } | null>(null);
  useEffect(() => {
    if (!support || keys.length === 0) return;
    let current = true;
    const timer = setTimeout(() => {
      void support
        .resolve(keys)
        .then((refs) => {
          if (current) setResult({ signature, support, refs });
        })
        .catch(() => undefined);
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [signature, support]);
  return result?.signature === signature && result.support === support ? result.refs : [];
}
