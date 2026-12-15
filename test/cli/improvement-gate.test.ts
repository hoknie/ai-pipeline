import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { describe, expect, it } from 'vitest';
import { request } from '../../src/presentation/ipc/client/index.ts';
import { startWebServer } from '../../src/presentation/web/server.ts';
import { aip, main, ownDaemon, sandbox } from './sandbox.ts';

const reason = 'Improvements are disabled';
const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : null);

describe('disabled improvement direct clients', () => {
  it('returns the same refusal over HTTP, CLI and real MCP despite a client-side opt-in', async () => {
    const box = sandbox();
    box.env.EXPERIMENTAL_IMPROVEMENTS = '0';
    const daemon = await ownDaemon(box);
    const paths = [
      join(box.repo, 'aip', 'settings.yaml'),
      join(box.env.XDG_CONFIG_HOME!, 'aip', 'settings.yaml'),
    ];
    const before = paths.map(read);
    box.env.EXPERIMENTAL_IMPROVEMENTS = '1';
    const web = await startWebServer({ socket: box.socket, auth: 'none' });
    const client = new Client({ name: 'disabled-improvements', version: '0' });
    try {
      const status = await fetch(`${web.url}api/system`).then((response) => response.json());
      expect(status).toMatchObject({ daemon: { improvementsEnabled: false } });
      for (const repository of [box.repo, '/missing/private/project']) {
        const response = await fetch(
          `${web.url}api/improvements/settings?scope=project&repository=${encodeURIComponent(repository)}`,
        );
        expect(response.ok).toBe(false);
        expect(await response.json()).toMatchObject({ error: reason });
        const cli = await aip(box, 'improvements', 'show', 'missing', '--project', repository);
        expect(cli.code).toBe(1);
        expect(cli.stderr).toContain(reason);
        expect(cli.stderr).not.toContain(repository);
      }
      const confirm = await fetch(`${web.url}api/improvements/decisions/confirm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: new URL(web.url).origin },
        body: JSON.stringify({ confirmationId: 'previously-issued' }),
      });
      expect(confirm.ok).toBe(false);
      expect(await confirm.json()).toMatchObject({ error: reason });
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [main, 'mcp'],
          cwd: box.repo,
          env: box.env as Record<string, string>,
        }),
      );
      for (const repository of [box.repo, '/missing/private/project']) {
        const result = await client.callTool({
          name: 'swarm_improvement_show',
          arguments: { params: { repository, id: 'missing' } },
        });
        expect(result).toMatchObject({ isError: true, content: [{ type: 'text', text: reason }] });
      }
      await expect(
        request(box.socket, 'improvement_settings_set', {
          scope: 'global',
          expectedRevision: 'previous',
          patch: { mode: 'proposals' },
        }),
      ).rejects.toThrow(reason);
      expect(paths.map(read)).toEqual(before);
      expect(
        daemon.application.database.prepare('SELECT COUNT(*) AS n FROM improvements').get(),
      ).toEqual({ n: 0 });
    } finally {
      await client.close();
      await web.close();
    }
  }, 30_000);
});
