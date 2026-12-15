import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { ArtifactView, RunCreated } from '../../src/presentation/ipc/contract/index.ts';
import { startWebServer } from '../../src/presentation/web/index.ts';
import { CODE_ONLY_CONFIG, harness, startRun, until } from '../daemon/harness.ts';
import { artifactPng } from './artifact-png.ts';

/** A real daemon/web server, isolated git/XDG and a fake agent publishing binary bytes. */
export async function artifactPanel(auth: 'none' | 'token' = 'token') {
  const h = await harness(
    `${CODE_ONLY_CONFIG}  delivery: { auto: false }\n`,
    {},
    {},
    {
      startDaemon: (await import('../../src/app/index.ts')).startDaemon,
      entry: [process.execPath, resolve('src/cli/main.ts')],
      temporaryDirectory: resolve('node_modules/.cache/artifact-runtime'),
    },
  );
  let web: Awaited<ReturnType<typeof startWebServer>> | undefined;
  try {
    const png = artifactPng();
    const names = ['screen.PNG', 'photo.jpg', 'photo.JPEG', 'animation.gif', 'screen.webp'];
    h.script({
      code: [
        {
          waitFor: h.gate('publish'),
          toolCalls: [
            ...names.map((name) => ({
              name: 'swarm_artifact',
              arguments: { file_name: name, path: name },
            })),
            ...[
              ['report.md', '# Artifact report\n\n**Modal** preview.'],
              ['build.log', '# literal log\n  second line'],
              ['active.svg', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'],
              ['page.html', '<script>alert(1)</script>'],
              ['broken.png', 'not an image'],
            ].map(([file_name, content]) => ({
              name: 'swarm_artifact',
              arguments: { file_name, content },
            })),
            { name: 'swarm_artifact', arguments: { file_name: 'large.png', path: 'large.png' } },
          ],
        },
      ],
    });
    const { runId } = (await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      groups: [{ title: 'Artifact gallery', task: 'publish fixtures' }],
    })) as RunCreated;
    const group = (await h.status(runId)).groups[0]!.slug;
    const detail = await h.group(runId, group);
    await until('artifact worktree', () => existsSync(join(detail.worktree, '.git')));
    for (const name of names) writeFileSync(join(detail.worktree, name), png);
    writeFileSync(join(detail.worktree, 'large.png'), Buffer.alloc(1024 * 1024 + 1));
    h.open('publish');
    await h.waitFor(runId, (run) => run.finished);
    const artifacts = (await h.call('group_artifacts', { runId, group })) as ArtifactView[];
    web = await startWebServer({
      socket: h.socket,
      host: '127.0.0.1',
      port: 0,
      auth,
      repository: h.repo,
      stateDirectory: h.state,
      assets: resolve('dist/web'),
    });
    return {
      h,
      web,
      runId,
      group,
      artifacts,
      png,
      close: async () => {
        await web!.close();
        await h.close();
      },
    };
  } catch (error) {
    await web?.close();
    await h.close();
    throw error;
  }
}
