import { describe, expect, it, vi } from 'vitest';
import { requestRepository } from '../../src/presentation/web/request.ts';

describe('improvement decision routing without a selected panel repository', () => {
  it.each(['preview', 'history', 'request', 'pending'])(
    '%s uses the decision binding, not a panel default',
    async (operation) => {
      const defaultRepository = vi.fn(async () => null);
      expect(
        await requestRepository(
          new URL(`http://localhost/api/improvements/decisions/${operation}`),
          { defaultRepository },
        ),
      ).toBe('');
      expect(defaultRepository).not.toHaveBeenCalled();
    },
  );

  it('still requires an explicit repository for project-scoped research', async () => {
    await expect(
      requestRepository(new URL('http://localhost/api/improvements/research'), {}),
    ).rejects.toThrow('no repository yet');
  });
});
