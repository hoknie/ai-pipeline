import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { GeneratedFile } from '../../types/index.ts';

// Bundled as a standalone OpenCode v2 plugin. No imports from the daemon at runtime.
export async function cacheInstructions(event: { request: Request; kind: string }) {
  const request = event.request;
  if (
    event.kind !== 'primary' ||
    request.method !== 'POST' ||
    !new URL(request.url).pathname.endsWith('/responses') ||
    request.headers.has('content-encoding') ||
    !request.headers.get('content-type')?.includes('application/json')
  )
    return;
  try {
    const body = (await request.clone().json()) as Record<string, unknown> | null;
    if (
      typeof body?.instructions !== 'string' ||
      !body.instructions.trim() ||
      !Array.isArray(body.input) ||
      body.previous_response_id ||
      body.conversation ||
      body.prompt
    )
      return;
    body.input.unshift({
      type: 'message',
      role: 'developer',
      content: [{ type: 'input_text', text: body.instructions }],
    });
    delete body.instructions;
    const headers = new Headers(request.headers);
    headers.delete('content-length');
    event.request = new Request(request, { body: JSON.stringify(body), headers });
  } catch {
    // A nonstandard or already consumed request stays with the original provider.
  }
}

export function cachePlugin(
  directory: string,
  model: string | null | undefined,
  config: Record<string, unknown>,
  disabled?: string,
): GeneratedFile[] {
  if (!model?.startsWith('gproxy/') || disabled === '0') return [];
  const dir = join(directory, 'aip-cache');
  const plugins = config.plugin;
  if (plugins !== undefined && !Array.isArray(plugins)) return [];
  config.plugin = [...(plugins ?? []), pathToFileURL(dir).href];
  return [
    {
      path: join(dir, 'package.json'),
      content: JSON.stringify({
        name: 'aip-cache',
        version: '1.0.0',
        type: 'module',
        main: './index.js',
        exports: './index.js',
      }),
    },
    {
      path: join(dir, 'index.js'),
      content: `export default {id:'aip-cache',async setup(ctx){
      await ctx.session.hook('http.request', ${cacheInstructions.toString()}, {providerID:'gproxy'})
    }}`,
    },
  ];
}
