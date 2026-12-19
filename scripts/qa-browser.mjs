import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir, tmpdir, platform } from 'node:os';
import { execFileSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const home = mkdtempSync(join(tmpdir(), 'qa-'));
try {
  const { PATH, LANG, PLAYWRIGHT_BROWSERS_PATH } = process.env;
  const cache = join(
    homedir(),
    platform() === 'darwin' ? 'Library/Caches' : '.cache',
    'ms-playwright',
  );
  const env = {
    PATH,
    LANG,
    CI: '1',
    HOME: home,
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_STATE_HOME: join(home, 'state'),
    PLAYWRIGHT_BROWSERS_PATH:
      PLAYWRIGHT_BROWSERS_PATH && existsSync(PLAYWRIGHT_BROWSERS_PATH)
        ? PLAYWRIGHT_BROWSERS_PATH
        : cache,
    GIT_CONFIG_GLOBAL: '/dev/null',
    npm_config_offline: 'true',
  };
  for (const agent of ['claude', 'opencode', 'pi', 'copilot'])
    env['AIP_' + agent.toUpperCase() + '_BIN'] = join(root, 'test/fakes', agent);
  const options = { cwd: root, env, stdio: 'inherit' };
  execFileSync('npm', ['run', 'build'], options);
  execFileSync(process.execPath, ['test/daemon/managed-evidence-browser.ts'], options);
} finally {
  rmSync(home, { recursive: true, force: true });
}
