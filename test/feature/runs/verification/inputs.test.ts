import { mkdir, realpath, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { approveVerificationInputs } from '../../../../src/feature/runs/services/verification/inputs.ts';
import { serviceHarness } from './service-harness.ts';

describe('verification observation approval adapter', () => {
  it('accepts the exact observed argv and canonical aliases of expected cwd', async () => {
    const h = await serviceHarness();
    try {
      await mkdir(join(h.options.worktree, 'nested'));
      await symlink('nested', join(h.options.worktree, 'alias'));
      h.options.cwd = 'alias';
      await expect(
        approveVerificationInputs(h.state, h.state.groups[0]!, h.options, 'nested', [
          'npm',
          'test',
        ]),
      ).resolves.toBe(await realpath(join(h.options.worktree, 'nested')));
    } finally {
      await h.close();
    }
  });

  it.each([['npm test'], ['test', 'npm'], ['npm', 'test', '--skip']])(
    'rejects observed argv differing in boundaries, order or length: %j',
    async (...argv) => {
      const h = await serviceHarness();
      try {
        h.options.argv = argv;
        await expect(
          approveVerificationInputs(h.state, h.state.groups[0]!, h.options, '.', ['npm', 'test']),
        ).rejects.toThrow('verification inputs are not available for this attempt');
      } finally {
        await h.close();
      }
    },
  );

  it.each(['nested', '..', 'external-alias'])(
    'rejects different or escaping observed cwd even when expected cwd is valid: %s',
    async (cwd) => {
      const h = await serviceHarness();
      try {
        await mkdir(join(h.options.worktree, 'nested'));
        await symlink(h.directory, join(h.options.worktree, 'external-alias'));
        h.options.cwd = cwd;
        await expect(
          approveVerificationInputs(h.state, h.state.groups[0]!, h.options, '.', ['npm', 'test']),
        ).rejects.toThrow('verification inputs are not available for this attempt');
      } finally {
        await h.close();
      }
    },
  );

  it('rejects a foreign real checkout without exposing its path', async () => {
    const h = await serviceHarness();
    try {
      const foreign = join(h.directory, 'private-foreign-checkout');
      await mkdir(foreign);
      h.options.worktree = foreign;
      const result = approveVerificationInputs(h.state, h.state.groups[0]!, h.options, '.');
      await expect(result).rejects.toThrow(
        'verification inputs are not available for this attempt',
      );
      await expect(result).rejects.not.toThrow('private-foreign-checkout');
    } finally {
      await h.close();
    }
  });
});
