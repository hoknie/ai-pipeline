import { describe, expect, it } from 'vitest';
import { spentTokensDetailed } from '../../../src/feature/runs/services/probes/progress.ts';
import { COMMAND_RUNTIME, type ProbeExperiment } from '../../../src/feature/runs/types/index.ts';
import { finish, group, run, step } from './helpers.ts';

describe('the honesty of probe token spend', () => {
  it('includes an unmeasured paid split attempt even when every ordinary attempt has usage', () => {
    const state = run(1);
    step(state);
    finish(state, 'done');
    const work = group(state);
    work.status = 'merged';
    work.mergeCommit = 'merge';
    work.attempts[0]!.usage = { inputTokens: 10, outputTokens: 5 };
    state.split = structuredClone(work);
    state.split.slug = '__split__';
    state.split.attempts[0]!.usage = null;
    state.run.finishedAt = 2000;
    const experiment = {
      runs: [{ runId: state.run.id, candidate: 'base', repetition: 1 }],
    } as ProbeExperiment;
    const states = { lookup: () => state };
    expect(spentTokensDetailed(states, experiment)).toEqual({ tokens: 15, unknown: true });
    state.split.attempts[0]!.usage = { inputTokens: 0, outputTokens: 0 };
    expect(spentTokensDetailed(states, experiment)).toEqual({ tokens: 15, unknown: false });
    state.split.attempts[0]!.runtime = COMMAND_RUNTIME;
    state.split.attempts[0]!.usage = null;
    expect(spentTokensDetailed(states, experiment)).toEqual({ tokens: 15, unknown: false });
  });

  it.each(['failed', 'cancelled'] as const)('does not make %s model attempts free', (status) => {
    const state = run(1);
    step(state);
    const work = group(state);
    work.status = status;
    work.attempts[0]!.status = status;
    work.attempts[0]!.usage = null;
    const experiment = { runs: [{ runId: state.run.id }] } as ProbeExperiment;
    expect(spentTokensDetailed({ lookup: () => state }, experiment)).toEqual({
      tokens: 0,
      unknown: true,
    });
    work.attempts[0]!.runtime = COMMAND_RUNTIME;
    expect(spentTokensDetailed({ lookup: () => state }, experiment)).toEqual({
      tokens: 0,
      unknown: false,
    });
  });
});
