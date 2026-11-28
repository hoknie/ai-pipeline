import { createContext, useContext, type ReactNode } from 'react';
import type { TaskMentionSupport } from '../../../lib/markdown/mentions/types.ts';

export const TaskMentionsContext = createContext<TaskMentionSupport | null>(null);
const DescriptionContext = createContext(false);
export const QueueMentionTargetContext = createContext<{ id: string; repository: string } | null>(
  null,
);

export function TaskMentionsProvider({
  support,
  children,
}: {
  support: TaskMentionSupport;
  children: ReactNode;
}) {
  return <TaskMentionsContext.Provider value={support}>{children}</TaskMentionsContext.Provider>;
}

/** Only task/group descriptions opt in, never arbitrary panel Markdown. */
export function TaskDescriptionScope({ children }: { children: ReactNode }) {
  return <DescriptionContext.Provider value>{children}</DescriptionContext.Provider>;
}

export function useDescriptionMentions() {
  const enabled = useContext(DescriptionContext);
  const support = useContext(TaskMentionsContext);
  return enabled ? support : null;
}
