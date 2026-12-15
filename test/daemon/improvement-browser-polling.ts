import { expect, type Page } from '@playwright/test';
import type { Harness } from './harness.ts';
import type { BrowserEvidence } from './improvement-browser-evidence.ts';

/** Exercise the real editor with HTTP available and every WebSocket retry refused. */
export async function pollingEditor(
  h: Harness,
  page: Page,
  url: string,
  evidence: BrowserEvidence,
) {
  const width = page.viewportSize()!.width;
  await page.routeWebSocket('**/api/ws', (socket) => socket.close());
  let reads = 0;
  let polls = 0;
  const record = (response: import('@playwright/test').Response) => {
    if (new URL(response.url()).pathname === '/api/system' && response.ok()) reads++;
    if (new URL(response.url()).pathname === '/api/runs' && response.ok()) polls++;
  };
  page.on('response', record);
  const flag = h.environment.EXPERIMENTAL_IMPROVEMENTS;
  try {
    await evidence.step(`polling/${width}/unsaved editor survives three true polls`, async () => {
      await page.goto(`${url}#settings/project/improvements`);
      await page.reload();
      // The fallback starts after 4 seconds. Wait for it before creating the draft.
      await expect.poll(() => polls, { timeout: 12_000 }).toBeGreaterThanOrEqual(1);
      const field = page.locator('#policy-history_window');
      await field.fill('12345');
      const before = reads;
      await expect.poll(() => reads, { timeout: 15_000 }).toBeGreaterThanOrEqual(before + 3);
      await expect(field).toHaveValue('12345');
      await evidence.screenshot(`polling-${width}-draft-preserved`);
    });
    await evidence.step(`polling/${width}/lost confirmation closes editor`, async () => {
      await page.route('**/api/system', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        await route.fulfill({ status: 503, body: '{}' });
      });
      try {
        await expect(page.getByRole('alert')).toContainText('Could not confirm', {
          timeout: 10_000,
        });
        await expect(page.locator('#policy-history_window')).toHaveCount(0);
        await expect(page.locator('a[href*="improvements"]')).toHaveCount(0);
        await evidence.screenshot(`polling-${width}-confirmation-lost`);
      } finally {
        await page.unroute('**/api/system');
      }
      await page.getByRole('button', { name: 'Retry', exact: true }).click();
      await expect(page.locator('#policy-history_window')).toBeVisible();
      await expect(page.locator('#policy-history_window')).not.toHaveValue('12345');
    });
    await evidence.step(`polling/${width}/daemon off closes unsaved editor`, async () => {
      await page.locator('#policy-history_window').fill('23456');
      const restarted = Promise.withResolvers<void>();
      await page.route('**/api/system', async (route) => {
        await restarted.promise;
        const response = await route.fetch();
        expect((await response.json()).daemon.improvementsEnabled).toBe(false);
        await new Promise((resolve) => setTimeout(resolve, 4000));
        await route.fulfill({ response });
      });
      try {
        await h.restart(() => {
          delete h.environment.EXPERIMENTAL_IMPROVEMENTS;
        });
        expect(await h.call('ping', {})).toMatchObject({ improvementsEnabled: false });
        restarted.resolve();
        await expect(
          page.getByRole('status').filter({ hasText: 'Improvements are disabled' }),
        ).toBeVisible({ timeout: 12_000 });
        await expect(page.locator('#policy-history_window')).toHaveCount(0);
        await expect(page.locator('a[href*="improvements"]')).toHaveCount(0);
        await evidence.screenshot(`polling-${width}-daemon-off`);
      } finally {
        await page.unroute('**/api/system');
      }
    });
  } finally {
    page.off('response', record);
    await h.restart(() => {
      h.environment.EXPERIMENTAL_IMPROVEMENTS = flag;
    });
    // routeWebSocket has no unroute counterpart: a fresh page restores the live transport.
  }
}
