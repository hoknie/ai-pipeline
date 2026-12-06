import { useEffect, useRef, useState } from 'react';
import type { useDecision } from './useDecision.ts';

export function useDecisionTarget(
  decision: ReturnType<typeof useDecision>,
  initialRepository: string,
  initialProposal: string,
  confirmationId?: string,
  refreshKey?: number,
) {
  const [repository, setRepository] = useState(initialRepository);
  const [proposal, setProposal] = useState(initialProposal);
  const seenRevision = useRef(refreshKey);
  const live = useRef(decision.live);
  useEffect(() => {
    live.current = decision.live;
  });
  const targetMatches = confirmationId
    ? decision.confirmationId === confirmationId && Boolean(decision.target)
    : decision.target?.repository === repository && decision.target?.proposalId === proposal;
  useEffect(() => {
    setRepository(initialRepository);
    setProposal(initialProposal);
    if (confirmationId) void decision.open(confirmationId);
    else if (initialRepository && initialProposal)
      void decision.load(initialRepository, initialProposal);
    // External target changes supersede work; callback and blocker changes do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmationId, initialRepository, initialProposal]);
  useEffect(() => {
    if (decision.busy || seenRevision.current === refreshKey) return;
    seenRevision.current = refreshKey;
    void decision.live();
    // Revisions arriving during a mutation are reconciled after it finishes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey, decision.busy]);
  useEffect(() => {
    const timer = window.setInterval(() => void live.current(), 5000);
    return () => window.clearInterval(timer);
  }, []);
  return { repository, setRepository, proposal, setProposal, targetMatches };
}
