import { describe, expect, it, vi } from 'vitest';
import { nativeDecisionPresence } from '../../src/platform/process/decision-presence.ts';

const prompt = {
  action: 'accept',
  repository: '/repo',
  pipeline: 'feature',
  expectedRevision: 7,
  previewDigest: 'exact-digest',
};
describe('native decision user-presence', () => {
  it('passes exact decision details as data and requires the affirmative macOS button', async () => {
    const run = vi.fn(async () => ({ stdout: 'Confirm\n' }));
    const confirm = nativeDecisionPresence('darwin', run);
    expect(await confirm(prompt)).toBe(true);
    const [file, args] = run.mock.calls[0] as unknown as [string, string[]];
    expect(file).toBe('/usr/bin/osascript');
    expect(args[1]).not.toContain('exact-digest');
    for (const value of ['accept', '/repo', 'feature', '7', 'exact-digest'])
      expect(args[2]).toContain(value);
    run.mockResolvedValue({ stdout: 'Cancel\n' });
    expect(await confirm(prompt)).toBe(false);
  });
  it('uses a non-markup default-cancel Linux dialog', async () => {
    const run = vi.fn(async () => ({ stdout: '' }));
    expect(await nativeDecisionPresence('linux', run)(prompt)).toBe(true);
    expect(run).toHaveBeenCalledWith(
      'zenity',
      expect.arrayContaining([
        '--no-markup',
        '--default-cancel',
        expect.stringContaining('exact-digest'),
      ]),
      expect.objectContaining({ timeout: 120_000 }),
    );
  });
  it.each(['darwin', 'linux'] as const)(
    'fails closed on %s cancellation, missing desktop or timeout',
    async (platform) => {
      const run = vi.fn(async () => {
        throw new Error('no independent user confirmation');
      });
      expect(await nativeDecisionPresence(platform, run)(prompt)).toBe(false);
    },
  );
  it('fails closed on unsupported platforms', async () => {
    const run = vi.fn();
    expect(await nativeDecisionPresence('win32', run)(prompt)).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});
