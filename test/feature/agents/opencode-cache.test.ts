import { it, expect } from 'vitest';
import {
  cacheInstructions,
  cachePlugin,
} from '../../../src/feature/agents/clients/opencode/cache.ts';

function request(overrides = {}, path = 'responses') {
  return new Request('https://example.test/v1/' + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer test',
      'content-length': '123',
    },
    body: JSON.stringify({
      instructions: 'rules',
      input: [{ role: 'user', content: 'task' }],
      tools: [],
      prompt_cache_key: 'key',
      ...overrides,
    }),
  });
}
it('moves the complete instruction text once without changing API routing or other fields', async () => {
  const e = { kind: 'primary', request: request() };
  await cacheInstructions(e);
  await cacheInstructions(e);
  expect(e.request.headers.get('authorization')).toBe('Bearer test');
  expect(e.request.headers.has('content-length')).toBe(false);
  expect(await e.request.json()).toEqual({
    input: [
      { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'rules' }] },
      { role: 'user', content: 'task' },
    ],
    tools: [],
    prompt_cache_key: 'key',
  });
});
it('leaves stateful, auxiliary and non-Responses traffic alone', async () => {
  for (const r of [
    request({ previous_response_id: 'old' }),
    request({ conversation: 'c' }),
    request({ input: 'text' }),
    request({}, 'chat/completions'),
  ]) {
    const e = { kind: 'primary', request: r };
    await cacheInstructions(e);
    expect(e.request).toBe(r);
    expect(r.bodyUsed).toBe(false);
  }
  const r = request(),
    e = { kind: 'title', request: r };
  await cacheInstructions(e);
  expect(e.request).toBe(r);
});
it('registers a scoped v2 hook alongside existing plugins', async () => {
  const config = { plugin: ['file:///existing'] };
  expect(cachePlugin('/tmp', 'other/model', config)).toEqual([]);
  expect(cachePlugin('/tmp', 'gproxy/model', config, '0')).toEqual([]);
  const files = cachePlugin('/tmp', 'gproxy/model', config);
  expect(config.plugin).toEqual(['file:///existing', 'file:///tmp/aip-cache']);
  expect(files[1]!.content).toContain('http.request');
  expect(files[1]!.content).toContain('gproxy');
});
