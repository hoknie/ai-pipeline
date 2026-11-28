import { useContext, useEffect, useRef } from 'react';
import { QueueMentionTargetContext } from './TaskMentions.tsx';

export function useQueueMentionTarget(id: string, repository: string) {
  const target = useContext(QueueMentionTargetContext);
  const row = useRef<HTMLLIElement>(null);
  const opened = target?.id === id && target.repository === repository;
  useEffect(() => {
    if (!opened) return;
    row.current?.focus();
    row.current?.scrollIntoView?.({ block: 'nearest' });
  }, [opened]);
  return { row, opened };
}
