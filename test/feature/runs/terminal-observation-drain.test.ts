import { describe, expect, it, vi } from 'vitest';
import {
  RunningAgents,
  trackExitObservation,
} from '../../../src/feature/runs/services/effects/running.ts';

describe('terminal observation shutdown drain', () => {
  it('waits for a removed process outcome still being enriched outside serial', async () => {
    const running = new RunningAgents();
    let persist!: () => void;
    const saved = vi.fn();
    const observation = new Promise<void>((resolve) => {
      persist = resolve;
    }).then(saved);
    trackExitObservation(running, observation);
    const drained = vi.fn();
    const drain = running.stopAll().then(drained);
    await Promise.resolve();
    await Promise.resolve();
    expect(drained).not.toHaveBeenCalled();
    persist();
    await drain;
    expect(saved).toHaveBeenCalledOnce();
    expect(drained).toHaveBeenCalledOnce();
  });
});
