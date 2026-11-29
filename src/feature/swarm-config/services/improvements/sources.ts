import { existsSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ConfigPaths } from '../../types/levels.ts';

function sourceDirectory(directory: string): string {
  try {
    return realpathSync(directory);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return resolve(directory);
    throw error;
  }
}

function settingsIdentity(directory: string): { dev: number; ino: number } | undefined {
  const yaml = join(directory, 'settings.yaml');
  const file = existsSync(yaml) ? yaml : join(directory, 'settings.yml');
  try {
    return statSync(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
}

/** Consent must come from a physically separate file, including symlinks and hardlinks. */
export function improvementSourcesCoincide(paths: ConfigPaths): boolean {
  if (sourceDirectory(paths.global.directory) === sourceDirectory(paths.project.directory))
    return true;
  const global = settingsIdentity(paths.global.directory);
  const project = settingsIdentity(paths.project.directory);
  return !!global && !!project && global.dev === project.dev && global.ino === project.ino;
}
