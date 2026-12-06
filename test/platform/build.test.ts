import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  codeRoot,
  currentBuild,
  fingerprintTree,
  packageRoot,
  packageVersion,
} from '../../src/platform/build/index.ts';

const repository = join(import.meta.dirname, '..', '..');
const copies: string[] = [];

afterEach(() => {
  for (const copy of copies.splice(0)) rmSync(copy, { recursive: true, force: true });
});

describe('current build', () => {
  it('fingerprints the whole code tree', () => {
    const build = currentBuild();
    expect(build.fingerprint).toBe(fingerprintTree(join(repository, 'src')).fingerprint);
    expect(build.version).toBe(packageVersion());
  });

  it('notices a change of a file outside the build folder', () => {
    const copy = mkdtempSync(join(tmpdir(), 'aip-build-'));
    copies.push(copy);
    cpSync(join(repository, 'src', 'platform', 'build'), join(copy, 'platform', 'build'), {
      recursive: true,
    });
    mkdirSync(join(copy, 'feature', 'runs', 'services'), { recursive: true });
    cpSync(
      join(repository, 'src', 'feature', 'runs', 'services', 'engine.ts'),
      join(copy, 'feature', 'runs', 'services', 'engine.ts'),
    );
    const before = fingerprintTree(copy).fingerprint;
    expect(fingerprintTree(copy).fingerprint).toBe(before);
    writeFileSync(join(copy, 'feature', 'runs', 'services', 'engine.ts'), '// changed\n', {
      flag: 'a',
    });
    expect(fingerprintTree(copy).fingerprint).not.toBe(before);
  });
});

describe('locations', () => {
  it('finds the package root with its manifest and templates', () => {
    expect(packageRoot()).toBe(repository);
    expect(existsSync(join(packageRoot(), 'package.json'))).toBe(true);
    expect(existsSync(join(packageRoot(), 'templates', 'aip'))).toBe(true);
  });

  it('finds the code root', () => {
    expect(codeRoot()).toBe(join(repository, 'src'));
  });
});
