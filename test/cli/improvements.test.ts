import { describe, expect, it } from 'vitest';
import { request } from '../../src/presentation/ipc/client/index.ts';
import type { ImprovementSettingsView } from '../../src/presentation/ipc/contract/index.ts';
import { aip, ownDaemon, sandbox } from './sandbox.ts';

describe('aip improvements', () => {
  it('reads and writes via the same IPC contract, then reports conflicts unchanged', async () => {
    const box = sandbox();
    const daemon = await ownDaemon(box);
    const socket = daemon.application.socket;
    await request(socket, 'repository_add', { path: box.repo });
    const view = (await request(socket, 'improvement_settings_get', {
      scope: 'project',
      repository: box.repo,
    })) as ImprovementSettingsView;
    const get = await aip(box, 'improvements', 'settings', 'get', '--project', box.repo);
    expect(get.code).toBe(0);
    expect(JSON.parse(get.stdout)).toEqual(view);
    const set = await aip(
      box,
      'improvements',
      'settings',
      'set',
      '--project',
      box.repo,
      '--expected-revision',
      view.revision,
      '{"mode":"off"}',
    );
    expect(set.code).toBe(0);
    expect(JSON.parse(set.stdout)).toMatchObject({ ok: true });
    const conflict = await aip(
      box,
      'improvements',
      'settings',
      'set',
      '--project',
      box.repo,
      '--expected-revision',
      view.revision,
      '{"mode":"proposals"}',
    );
    expect(JSON.parse(conflict.stdout)).toMatchObject({ ok: false, reason: 'conflict' });
    const list = await aip(box, 'improvements', 'list', '--project', box.repo, '--limit', '1');
    expect(JSON.parse(list.stdout)).toEqual(
      await request(socket, 'improvement_list', { repository: box.repo, limit: 1 }),
    );
  });

  it('rejects mixed scope and extra fields without changing policy', async () => {
    const box = sandbox();
    await ownDaemon(box);
    const mixed = await aip(
      box,
      'improvements',
      'settings',
      'get',
      '--global',
      '--project',
      box.repo,
    );
    expect(mixed.code).toBe(1);
    expect(mixed.stderr).toContain('--global cannot be combined with --project');
    const invalid = await aip(
      box,
      'improvements',
      'settings',
      'set',
      '--global',
      '--expected-revision',
      'v',
      '{"execute":true}',
    );
    expect(invalid.code).toBe(1);
    expect(invalid.stderr).toContain('invalid improvement parameters');
  });

  it('reports sanitized nested patch paths and rejects unsupported global pipeline scope', async () => {
    const box = sandbox();
    const invalid = await aip(
      box,
      'improvements',
      'settings',
      'set',
      '--global',
      '--expected-revision',
      'v',
      '{"analysis":{"tokens":"SECRET_VALUE"},"SECRET_FIELD":true}',
    );
    expect(invalid.code).toBe(1);
    expect(invalid.stderr).toContain('params.patch.analysis.tokens');
    expect(invalid.stderr).not.toContain('SECRET');
    const globalPipeline = await aip(
      box,
      'improvements',
      'settings',
      'get',
      '--global',
      '--pipeline',
      'feature',
    );
    expect(globalPipeline.code).toBe(1);
    expect(globalPipeline.stderr).toContain('invalid improvement parameters');
  });
});
