import { describe, expect, it } from 'vitest';
import { transition } from '../../../../src/feature/runs/machine/index.ts';
import { userMessage } from '../../../../src/feature/agents/types/index.ts';
import { launchInput } from '../../../../src/feature/runs/services/effects/prepare/continuation.ts';
import {
  buildInput,
  continuationForAttempt,
  findingsText,
} from '../../../../src/feature/runs/types/index.ts';
import { temporaryStorage } from '../../storage.ts';
import { finish, run } from '../helpers.ts';
import { atReview, finding, group, review, runningAttempt, step } from './helpers.ts';

describe('continuation source regressions', () => {
  it('delivers the latest ordinary plan without fabricating a managed acceptance', () => {
    const state = run(1);
    state.run.continuationEnvelope = { version: 1 };
    step(state);
    finish(state, 'done', { summary: 'NORMAL_PLAN_OUTPUT' });
    step(state);
    const envelope = continuationForAttempt(state, group(state), runningAttempt(state))!;
    const plan = envelope.records.find((r) => r.kind === 'handoff')!;
    expect(plan).toMatchObject({
      authority: 'model-advisory',
      source: { kind: 'attempt', seq: 1, age: 0 },
      value: { summary: 'NORMAL_PLAN_OUTPUT', accepted: false },
    });
    expect(envelope.records.find((r) => r.kind === 'cursor')!.value).toMatchObject({
      lastAccepted: null,
    });
  });

  it('keeps report checks and recovery plans advisory with their own source age', () => {
    const state = atReview();
    state.run.continuationEnvelope = { version: 1 };
    const current = group(state);
    const code = current.attempts.find((a) => a.stepId === 'code')!;
    const plan = current.attempts.find((a) => a.stepId === 'plan')!;
    plan.report!.strategy = {
      summary: 'OLDER_RECOVERY',
      slices: [{ title: 'slice', acceptance: 'claim' }],
    };
    const input = runningAttempt(state).input;
    input.review!.strategy = plan.report!.strategy;
    input.continuationEnvelope = buildInput(state.run, current, {
      stepIndex: runningAttempt(state).stepIndex,
      resume: false,
      feedback: null,
      humanAnswer: null,
    }).continuationEnvelope;
    const envelope = continuationForAttempt(state, current, runningAttempt(state))!;
    const canonical = JSON.stringify(envelope.records.filter((r) => r.authority === 'canonical'));
    expect(canonical).not.toContain('all tests passed after the final edit');
    expect(canonical).not.toContain('OLDER_RECOVERY');
    const handoffs = envelope.records.filter((r) => r.kind === 'handoff');
    expect(handoffs.find((r) => r.source.seq === code.seq)).toMatchObject({
      authority: 'model-advisory',
      source: { generation: code.generation, revision: code.input.review!.revision },
      value: { implementation: code.report!.implementation },
    });
    expect(handoffs.find((r) => r.source.seq === plan.seq)).toMatchObject({
      source: { age: code.seq - plan.seq },
      value: { strategy: plan.report!.strategy },
    });
  });

  it('keeps original and group requirements separate across persistence and launch', () => {
    const state = atReview();
    state.run.continuationEnvelope = { version: 1 };
    const current = group(state);
    state.split = {
      ...structuredClone(current),
      slug: '_split',
      task: 'ORIGINAL_GLOBAL_REQUIREMENT',
    };
    current.task = 'GROUP_LOCAL_REQUIREMENT';
    const attempt = runningAttempt(state);
    attempt.input = buildInput(
      state.run,
      { ...current, attempts: current.attempts.filter((a) => a.seq < attempt.seq) },
      {
        stepIndex: attempt.stepIndex,
        resume: false,
        feedback: null,
        humanAnswer: null,
      },
      undefined,
      { originalTask: state.split.task },
    );
    const store = temporaryStorage();
    try {
      store.runs.saveRun(state);
      const loaded = store.runs.loadRun(state.run.id)!;
      const restored = group(loaded).attempts.at(-1)!;
      expect(restored.input.continuationEnvelope!.records).toEqual([]);
      group(loaded).decisions.push({
        stepId: 'review',
        question: 'A later question',
        answer: 'A later answer',
        by: 'human',
      });
      const envelope = continuationForAttempt(loaded, group(loaded), restored)!;
      expect(envelope.records.filter((record) => record.kind === 'decision')).toEqual([]);
      expect(envelope.records).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            source: { kind: 'task', scope: 'original' },
            value: 'ORIGINAL_GLOBAL_REQUIREMENT',
          }),
          expect.objectContaining({
            source: { kind: 'task', scope: 'group' },
            value: 'GROUP_LOCAL_REQUIREMENT',
          }),
        ]),
      );
      expect(envelope.provenance.afterSeq).toBe(restored.seq - 1);
    } finally {
      store.database.close();
    }
  });

  it('pins fallback review revision and delivery cursor to the actual worker', () => {
    const state = atReview();
    state.run.continuationEnvelope = { version: 1 };
    review(state, [finding()]);
    step(state);
    const attempt = runningAttempt(state);
    attempt.resumeSession = 'original-session';
    const assignment = structuredClone(attempt.input.review);
    transition(
      state,
      { kind: 'conversation_unavailable', group: 'group-1', seq: attempt.seq },
      3000,
    );
    const envelope = attempt.input.continuationEnvelope!;
    expect(envelope.provenance).toMatchObject({
      mode: 'full',
      afterSeq: attempt.seq - 1,
      generation: attempt.seq,
    });
    expect(envelope.records.find((r) => r.kind === 'review')!.value).toMatchObject({
      revision: assignment!.revision,
    });
    expect(attempt.input.review).toEqual(assignment);
    expect(continuationForAttempt(state, group(state), attempt)).toEqual(envelope);
    const store = temporaryStorage();
    try {
      store.runs.saveRun(state);
      const loaded = store.runs.loadRun(state.run.id)!;
      const recoveredGroup = group(loaded);
      const recovered = runningAttempt(loaded);
      expect(recovered.input.continuationEnvelope!.records).toEqual([]);
      const prompt = userMessage(
        launchInput({
          state: loaded,
          group: recoveredGroup,
          attempt: recovered,
        }),
      );
      const rendered = JSON.parse(
        prompt.split('\n').find((line) => line.startsWith('{"version":'))!,
      );
      expect(rendered.provenance).toMatchObject({
        mode: 'full',
        step: recovered.stepId,
        afterSeq: recovered.seq - 1,
        generation: recovered.seq,
      });
      const canonicalReview = rendered.records.find(
        (record: { kind: string }) => record.kind === 'review',
      );
      expect(canonicalReview).toMatchObject({
        authority: 'canonical',
        value: { revision: assignment!.revision },
      });
      expect(canonicalReview.value.revision.implementationSeq).toBe(recovered.seq);
      expect(canonicalReview.value.revision.implementationSeq).not.toBe(recovered.seq + 1);
      expect(prompt).not.toContain(`"implementationSeq":${recovered.seq + 1}`);
    } finally {
      store.database.close();
    }
  });

  it('removes only the exact generated finding block while retaining positional answer and source', () => {
    const state = atReview();
    state.run.continuationEnvelope = { version: 1 };
    const findings = [
      finding('R1'),
      finding('R2', { file: 'second.ts', scenario: 'SECOND_FINDING' }),
    ];
    review(state, findings);
    const current = group(state);
    const asking = current.attempts.at(-1)!;
    const prefix =
      'review limit exhausted (8 rejections, limit 8). Choose a revised scope, a different implementation strategy or specialist, or explicitly authorize one more attempt. Counters are not reset.';
    const question = `${prefix}\n\n${findingsText(findings)}`;
    current.decisions.push({
      stepId: 'review',
      question,
      answer: 'keep the second',
      by: 'human',
      attemptSeq: asking.seq,
    });
    let envelope = buildInput(state.run, current, current.pending!).continuationEnvelope!;
    const decision = envelope.records.find((r) => r.kind === 'decision')!;
    expect(decision).toMatchObject({
      source: { kind: 'decision', index: 0 },
      value: { answer: 'keep the second' },
    });
    expect(JSON.stringify(decision.value)).toContain('2. [R2] second.ts');
    expect(JSON.stringify(decision.value)).toContain(`attempt ${asking.seq}`);
    expect(JSON.stringify(decision.value)).not.toContain('SECOND_FINDING');
    current.decisions[0]!.question = `User-authored preface\n${question}`;
    envelope = buildInput(state.run, current, current.pending!).continuationEnvelope!;
    expect(envelope.records.find((r) => r.kind === 'decision')!.value).toMatchObject({
      question: current.decisions[0]!.question,
    });
  });
});
