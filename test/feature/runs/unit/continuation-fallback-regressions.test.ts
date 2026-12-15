import { describe, expect, it } from 'vitest';
import { dispatch, transition } from '../../../../src/feature/runs/machine/index.ts';
import { MESSAGE_GROUP } from '../../../../src/feature/runs/types/index.ts';
import { fixture } from './continuation-fixture.ts';

describe('implementation resume fallback scope and final tree proof', () => {
  it.each(['unknown', 'outside', 'clean'] as const)(
    'permits a refused resume replacement only with a known clean final tree: %s',
    (result) => {
      const { state, group: g, attempt, scope } = fixture();
      attempt.resumeSession = 'session-1';
      transition(
        state,
        {
          kind: 'attempt_exited',
          group: g.slug,
          seq: attempt.seq,
          exit: {
            sessionId: 'session-1',
            usage: { inputTokens: 10, outputTokens: 0 },
            failure: null,
            outsideChanges: [],
            resumeRefusedBeforeTask: true,
          },
        },
        4000,
      );
      // The clean CLI snapshot is not proof of descendant writes or exit.
      expect(g.status).toBe('running');
      expect(g.singleUnit!.resumeFallbackUsed).toBeUndefined();
      expect(dispatch([state], 4001)).toEqual([]);
      transition(
        state,
        {
          kind: 'unit_writer_exited',
          scope,
          elapsedMs: 1000,
          ...(result === 'unknown'
            ? {}
            : {
                outside: {
                  outsideChanges: result === 'outside' ? ['outside.txt'] : [],
                  outsideChangesUnknown: false,
                },
              }),
        },
        4002,
      );
      expect(g.status).toBe(result === 'clean' ? 'queued' : 'failed');
      expect(g.singleUnit!.resumeFallbackUsed).toBe(result === 'clean' ? true : undefined);
      if (result === 'clean') {
        expect(dispatch([state], 4003)).toHaveLength(1);
        expect(g.attempts.at(-1)!.resumeSession).toBeNull();
      } else expect(dispatch([state], 4003)).toEqual([]);
    },
  );

  it('does not spend or require an implementation fallback slot for a reviewer', () => {
    const { state, group: g, attempt } = fixture();
    attempt.stepId = 'review';
    attempt.stepIndex = 2;
    attempt.resumeSession = 'review-session';
    g.singleUnit!.resumeFallbackUsed = true;
    transition(state, { kind: 'conversation_refused', group: g.slug, seq: attempt.seq }, 4000);
    expect(g.status).toBe('queued');
    expect(g.pending).toMatchObject({ stepIndex: 2, resume: false });
    expect(g.singleUnit!.resumeFallbackUsed).toBe(true);
  });

  it('same-named service steps accept ordinary sessions and reports without implementation admission', () => {
    const { state, group: g } = fixture();
    const service = structuredClone(g);
    state.run.config.delivery.messageSpecialist = 'coder';
    service.slug = MESSAGE_GROUP;
    delete service.singleUnit;
    state.message = service;
    const attempt = service.attempts.at(-1)!;
    attempt.sessionId = null;
    delete attempt.input.review;
    transition(
      state,
      {
        kind: 'attempt_session',
        group: service.slug,
        seq: attempt.seq,
        sessionId: 'service-session',
      },
      4000,
    );
    expect(attempt.sessionId).toBe('service-session');
    transition(
      state,
      {
        kind: 'report',
        group: service.slug,
        seq: attempt.seq,
        report: { verdict: 'done', summary: 'Service finished', feedback: null },
      },
      4001,
    );
    expect(attempt.report?.summary).toBe('Service finished');
  });
});
