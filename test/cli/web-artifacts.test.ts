import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { artifactPanel } from '../fixtures/artifact-panel.ts';

describe('artifact image HTTP previews', () => {
  let fixture: Awaited<ReturnType<typeof artifactPanel>>;
  beforeAll(async () => {
    fixture = await artifactPanel();
  });
  afterAll(async () => {
    await fixture?.close();
  });

  function url(name: string, inline = true) {
    const artifact = fixture.artifacts.find((item) => item.fileName === name)!;
    return `http://127.0.0.1:${fixture.web.port}/api/runs/${fixture.runId}/groups/${fixture.group}/artifacts/${artifact.id}${inline ? '?inline=1' : ''}`;
  }
  const headers = () => ({ 'x-aip-token': fixture.web.token ?? '' });

  it.each([
    ['screen.PNG', 'image/png'],
    ['photo.jpg', 'image/jpeg'],
    ['photo.JPEG', 'image/jpeg'],
    ['animation.gif', 'image/gif'],
    ['screen.webp', 'image/webp'],
  ])('lists and serves %s with the safe MIME type and exact binary bytes', async (name, type) => {
    expect(fixture.artifacts.find((item) => item.fileName === name)?.preview).toBe('image');
    const response = await fetch(url(name), { headers: headers() });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(type);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-disposition')).toBeNull();
    expect(Buffer.from(await response.arrayBuffer())).toEqual(fixture.png);
  });

  it.each(['active.svg', 'page.html'])('keeps %s download-only', async (name) => {
    expect(fixture.artifacts.find((item) => item.fileName === name)?.preview).toBeNull();
    expect((await fetch(url(name), { headers: headers() })).status).toBe(400);
    const download = await fetch(url(name, false), { headers: headers() });
    expect(download.status).toBe(200);
    expect(download.headers.get('content-type')).toBe('application/octet-stream');
    expect(download.headers.get('content-disposition')).toContain('attachment;');
    expect(download.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('retains text previews, binary downloads and authentication', async () => {
    const text = await fetch(url('report.md'), { headers: headers() });
    expect(text.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await text.text()).toContain('# Artifact report');
    const download = await fetch(url('screen.PNG', false), { headers: headers() });
    expect(download.headers.get('content-disposition')).toContain('attachment;');
    expect(Buffer.from(await download.arrayBuffer())).toEqual(fixture.png);
    expect((await fetch(url('screen.PNG'))).status).toBe(401);
    expect((await fetch(url('screen.PNG'), { method: 'DELETE', headers: headers() })).status).toBe(
      405,
    );
  });
});
