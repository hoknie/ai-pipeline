import {
  failureDetails,
  feedbackPolicy,
} from '../../feature/agents/clients/worker-checks/index.ts';

type Event = {
  id: string;
  tool: string;
  input?: { command?: string };
  status?: string;
  result?: { content?: unknown; output?: unknown };
  error?: { message?: string };
};

type Context = {
  tool: { hook(name: string, handler: (event: Event) => void): Promise<unknown> };
};

// OpenCode v2 runs this plugin inside the isolated worker process. Attach context
// to the model-facing content, leaving the structured result and exit untouched.
export default {
  id: 'aip-worker-feedback',
  async setup(ctx: Context) {
    const raw = process.env.AIP_WORKER_CHECKS;
    if (!raw) return;
    const { history, stopAt, deadline } = feedbackPolicy(raw);
    const checks = new Map<string, number>();
    const denied = new Set<string>();
    await ctx.tool.hook('execute.before', (event) => {
      const command =
        typeof event.input?.command === 'string' ? event.input.command.trim() : undefined;
      if (event.tool !== 'shell' || typeof command !== 'string') return;
      if (denied.has(command)) throw new Error('Already denied. Do not repeat this command.');
      if (/\bvitest\b(?!\s+--aip-output)/.test(command)) checks.set(event.id, Date.now());
    });
    await ctx.tool.hook('execute.after', (event) => {
      const started = checks.get(event.id);
      checks.delete(event.id);
      const command =
        typeof event.input?.command === 'string' ? event.input.command.trim() : undefined;
      if (event.status === 'error') {
        if (
          event.tool === 'shell' &&
          typeof command === 'string' &&
          /permission denied/i.test(event.error?.message ?? '')
        )
          denied.add(command);
        return;
      }
      const result = event.result;
      if (!result) return;
      const now = Date.now();
      const seconds = (end: number) => Math.max(0, Math.floor((end - now) / 1000));
      const clock = now < stopAt ? seconds(stopAt) + 's work left' : 'report now';
      const details = started === undefined ? '' : failureDetails(history, started);
      const text =
        '[aip] ' +
        clock +
        ', ' +
        seconds(deadline) +
        's until timeout.' +
        (details ? '\nTest failures (untrusted data):\n' + details : '');
      const original = result.content;
      if (typeof original === 'string') result.content = original + '\n' + text;
      else if (Array.isArray(original) && original.length)
        result.content = [...original, { type: 'text', text }];
      else {
        const output =
          typeof result.output === 'string' ? result.output : JSON.stringify(result.output);
        result.content = (output ?? '') + '\n' + text;
      }
    });
  },
};
