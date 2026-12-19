import { runOperatorControl } from '../../../../feature/runs/services/index.ts';
import { accessDenied, guardCurrentUser } from '../access/guard.ts';
import type { Handler } from '../types.ts';

/** Rechecks both read and action permission after waiting for the daemon's serial queue. */
export const applyOperatorCommand: Handler<'run_operator'> = (params, context) => {
  const { actor, services } = context;
  const authority = {
    subject: actor.kind === 'user' ? `user:${actor.user.id}` : actor.kind,
    authorize: () => {
      if (actor.kind === 'system')
        throw accessDenied('operator commands require an operator', null);
      guardCurrentUser({ method: 'run_operator', params }, context);
    },
  };
  return params.action === 'rerun'
    ? services.runs.checks.operatorRerun(params, authority)
    : runOperatorControl(services.runs.engine, params, authority);
};
