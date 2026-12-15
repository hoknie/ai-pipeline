import { expect, type Browser, type Page } from '@playwright/test';
import { join } from 'node:path';
import { fingerprintTree } from '../../src/platform/build/index.ts';
import { DEFAULT_ASSETS, startWebServer } from '../../src/presentation/web/server.ts';
import type { Harness } from './harness.ts';
import { browserEvidence, type BrowserEvidence } from './improvement-browser-evidence.ts';
import { pollingEditor } from './improvement-browser-polling.ts';
import {
  enabledNavigation,
  noPageOverflow,
  openMenu,
  sourceLoaded,
} from './improvement-browser-navigation.ts';

const viewports = [
  { width: 1440, height: 1000 },
  { width: 390, height: 844 },
];

async function disabledScreen(page: Page) {
  await expect(
    page.getByRole('status').filter({ hasText: 'Improvements are disabled' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0);
  await expect(page.locator('[data-group="improvements"] input')).toHaveCount(0);
}

async function offNavigation(
  page: Page,
  url: string,
  card: string,
  sourceRunId: string,
  evidence: BrowserEvidence,
) {
  const width = page.viewportSize()!.width;
  await evidence.step(`off/${width}/ordinary source and menu`, async () => {
    await page.goto(`${url}#runs/${sourceRunId}`);
    await sourceLoaded(page, sourceRunId);
    await expect(page.locator(`a[href*="sourceRun=${sourceRunId}"]`)).toHaveCount(0);
    await openMenu(page);
    await expect(page.getByRole('link', { name: 'Improvements', exact: true })).toHaveCount(0);
    await evidence.screenshot(`off-${width}-menu`);
    if (width < 768) await page.keyboard.press('Escape');
    await noPageOverflow(page);
    await evidence.screenshot(`off-${width}-ordinary-source`);
  });
  for (const hash of [
    '#improvements',
    card,
    '#settings/global/improvements',
    '#settings/project/improvements',
  ]) {
    await evidence.step(`off/${width}/bookmark ${hash}`, async () => {
      await page.goto(`${url}${hash}`);
      await disabledScreen(page);
      await page.reload();
      await disabledScreen(page);
      await noPageOverflow(page);
      const scope = hash.includes('/global/') ? 'global' : 'project';
      const settings = hash.startsWith('#settings');
      const exit = page.getByRole('link', {
        name: settings ? 'Back to ordinary settings' : 'Back to tasks',
        exact: true,
      });
      await expect(exit).toBeVisible();
      await evidence.screenshot(
        `off-${width}-${settings ? `settings-${scope}` : hash === card ? 'card' : 'list'}`,
      );
      await exit.click();
      await expect(page).toHaveURL((value) =>
        settings
          ? value.hash.startsWith(`#settings/${scope}/`) && !value.hash.includes('improvements')
          : value.hash === '#runs',
      );
      if (settings)
        await expect(page.locator(`a[href="#settings/${scope}/improvements"]`)).toHaveCount(0);
    });
  }
}

async function onFailures(page: Page, url: string, project: string, evidence: BrowserEvidence) {
  const width = page.viewportSize()!.width;
  await evidence.step(`on/${width}/empty selection`, async () => {
    await page.goto(`${url}#improvements?project=${project}&status=failed`);
    await expect(
      page.getByText('No improvements match this selection.', { exact: true }),
    ).toBeVisible();
    await evidence.screenshot(`on-${width}-empty`);
  });
  await evidence.step(`on/${width}/unavailable card`, async () => {
    const response = page.waitForResponse((value) =>
      value.url().includes('/api/improvements/research/detail?'),
    );
    await page.goto(`${url}#improvements/qa-missing-card?project=${project}`);
    expect((await response).ok()).toBe(false);
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0);
    await expect(
      page.getByText('No improvements match this selection.', { exact: true }),
    ).toHaveCount(0);
    await noPageOverflow(page);
    await evidence.screenshot(`on-${width}-unavailable`);
  });
  await evidence.step(`on/${width}/load error and retry`, async () => {
    // Only the transport failure is injected; all normal reads use the real daemon.
    const pattern = '**/api/improvements/research?*';
    await page.route(pattern, (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'QA research transport unavailable' }),
      }),
    );
    try {
      await page.goto(`${url}#improvements?project=${project}&status=failed`);
      await expect(
        page.getByText('QA research transport unavailable', { exact: false }),
      ).toBeVisible();
      await expect(
        page.getByText('No improvements match this selection.', { exact: true }),
      ).toHaveCount(0);
      await evidence.screenshot(`on-${width}-load-error`);
    } finally {
      await page.unroute(pattern);
    }
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(
      page.getByText('No improvements match this selection.', { exact: true }),
    ).toBeVisible();
    await evidence.screenshot(`on-${width}-load-recovered`);
  });
  await evidence.step(`on/${width}/availability failure stays closed and retries`, async () => {
    const pattern = '**/api/system';
    await page.route(pattern, (route) => {
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'QA availability transport unavailable' }),
      });
    });
    try {
      await page.goto(`${url}#improvements?project=${project}&status=failed`);
      await page.reload();
      await expect(page.getByRole('alert')).toContainText(
        'Could not confirm improvement availability',
      );
      await expect(page.getByRole('link', { name: 'Improvements', exact: true })).toHaveCount(0);
      await expect(page.getByRole('combobox', { name: 'Project', exact: true })).toHaveCount(0);
      await noPageOverflow(page);
      await evidence.screenshot(`on-${width}-availability-error`);
    } finally {
      await page.unroute(pattern);
    }
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(
      page.getByText('No improvements match this selection.', { exact: true }),
    ).toBeVisible();
    await evidence.screenshot(`on-${width}-availability-recovered`);
  });
}

/** One asset tree, one temporary database, on -> off -> on; never a component fixture. */
export async function browserGate(
  h: Harness,
  browser: Browser,
  id: string,
  sourceRunId: string,
  action: string,
) {
  const context = await browser.newContext({ viewport: viewports[0], locale: 'en-US' });
  const page = await context.newPage();
  const output = join(import.meta.dirname, '../../.aip/qa/improvements', action, 'gate');
  const evidence = browserEvidence(h, page, output);
  const initialFlag = h.environment.EXPERIMENTAL_IMPROVEMENTS;
  const project = encodeURIComponent(h.repo);
  const card = `#improvements/${encodeURIComponent(id)}?project=${project}&sourceRun=${sourceRunId}`;
  const web = await startWebServer({ socket: h.socket, auth: 'none', assets: DEFAULT_ASSETS });
  let off = false;
  try {
    await evidence.step('daemon confirms opt-in before browser acceptance', async () => {
      expect(await h.call('ping', {})).toMatchObject({ improvementsEnabled: true });
    });
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await enabledNavigation(h, page, web.url, id, sourceRunId, evidence);
      await onFailures(page, web.url, project, evidence);
    }
    await page.goto(`${web.url}${card}`);
    await expect(page.getByRole('button', { name: 'Accept', exact: true })).toBeEnabled();
    await evidence.step('restart off invalidates an already open card', async () => {
      await h.restart(() => {
        delete h.environment.EXPERIMENTAL_IMPROVEMENTS;
      });
      off = true;
      expect(await h.call('ping', {})).toMatchObject({ improvementsEnabled: false });
      // No navigation/reload: live reconnection must discard previously authorized data.
      await disabledScreen(page);
      await evidence.screenshot('off-390-reconnected-card');
    });
    const forbiddenRequests: string[] = [];
    const record = (request: import('@playwright/test').Request) => {
      if (new URL(request.url()).pathname.startsWith('/api/improvements/'))
        forbiddenRequests.push(request.url());
    };
    page.on('request', record);
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await offNavigation(page, web.url, card, sourceRunId, evidence);
    }
    await evidence.step('off has no background improvement data requests', async () => {
      // Longer than the ordinary research refresh interval; off must not retain its timer.
      await page.goto(`${web.url}${card}`);
      await disabledScreen(page);
      await page.waitForTimeout(10_250);
      expect(forbiddenRequests).toEqual([]);
    });
    page.off('request', record);
    await evidence.step('restart on restores saved card with identical built assets', async () => {
      await h.restart(() => {
        h.environment.EXPERIMENTAL_IMPROVEMENTS = initialFlag;
      });
      off = false;
      expect(await h.call('ping', {})).toMatchObject({ improvementsEnabled: true });
      await expect(page.getByRole('button', { name: 'Accept', exact: true })).toBeEnabled();
      expect(fingerprintTree(DEFAULT_ASSETS)).toEqual(evidence.assets);
      await evidence.screenshot('on-390-restored-card');
    });
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await pollingEditor(h, page, web.url, evidence);
    }
    expect(evidence.errors).toEqual([]);
    evidence.save('passed');
  } catch (error) {
    await evidence.screenshot('failure').catch(() => undefined);
    evidence.save('failed', error);
    throw error;
  } finally {
    await context.close();
    await web.close();
    if (off)
      await h.restart(() => {
        h.environment.EXPERIMENTAL_IMPROVEMENTS = initialFlag;
      });
  }
}
