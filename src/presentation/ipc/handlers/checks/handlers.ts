import type { HandlerTable } from '../types.ts';

/** Each service call reauthorizes the live token, including cache hits and repeated pages. */
export const checkHandlers = {
  worker_check_request: (params, { services }) => services.runs.checks.request(params),
  worker_check_status: (params, { services }) => services.runs.checks.status(params),
  worker_check_read_output: (params, { services }) => services.runs.checks.readOutput(params),
} satisfies Partial<HandlerTable>;
