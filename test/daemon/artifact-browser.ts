/** Affected-screen acceptance: build the panel, then run this with the installed Chromium.
 * Uses the real source daemon, IPC, HTTP and production panel assets, isolated git/XDG/fake CLI.
 * No real agents, user configuration or existing daemon are used.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';

import { artifactPanel } from '../fixtures/artifact-panel.ts';

const output = resolve('node_modules/.cache/artifact-acceptance', String(Date.now()));
mkdirSync(output, { recursive: true });
const fixture = await artifactPanel('none');
const evidence: unknown[] = [];
const errors: string[] = [];
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const route = `#runs/${fixture.runId}/${fixture.group}?tab=artifacts`;
const base = `http://127.0.0.1:${fixture.web.port}/`;
try {
  if (process.argv.includes('--serve')) {
    console.log(`QA URL: ${base}${route}`);
    console.log('Isolated source daemon + dist/web. Stop with Ctrl-C.');
    await new Promise<void>((done) => {
      process.once('SIGINT', done);
      process.once('SIGTERM', done);
    });
  } else {
    browser = await chromium.launch({ headless: true });
    for (const viewport of [
      { width: 1280, height: 800 },
      { width: 390, height: 844 },
    ]) {
      const page = await browser.newPage({ viewport });
      page.on('pageerror', (error) => errors.push(error.message));
      await page.addInitScript(() =>
        localStorage.setItem('aip.web.language', JSON.stringify('en')),
      );
      await page.goto(`${base}#runs`);
      await page.locator(`[data-run="${fixture.runId}"] > button`).click();
      await page.getByRole('tab', { name: /^Artifacts/ }).click();
      await expect(page).toHaveURL(new RegExp('tab=artifacts'));
      assert.equal(await page.getByRole('dialog').count(), 0);
      await page.getByRole('button', { name: 'Open report.md', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('heading', { name: 'Artifact report' })).toBeVisible();
      await page.screenshot({ path: join(output, `${viewport.width}-markdown.png`) });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Open report.md', exact: true })).toBeFocused();
      await page.getByRole('button', { name: 'Open screen.PNG', exact: true }).click();
      const image = dialog.getByRole('img');
      await expect(image).toBeVisible();
      await expect
        .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
        .toBe(480);
      await expect(dialog.getByRole('status')).toHaveCount(0);
      const bounds = await dialog.boundingBox();
      assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= viewport.width);
      await page.screenshot({ path: join(output, `${viewport.width}-image.png`) });
      const downloadEvent = page.waitForEvent('download');
      await dialog.getByRole('link', { name: 'Download screen.PNG', exact: true }).click();
      const download = await downloadEvent;
      assert.equal(download.suggestedFilename(), 'screen.PNG');
      const downloadPath = await download.path();
      assert(downloadPath);
      assert.deepEqual(readFileSync(downloadPath), fixture.png);
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await page.getByRole('button', { name: 'Open broken.png', exact: true }).click();
      await expect(dialog.getByRole('alert')).toContainText('Cannot display the image');
      await expect(
        dialog.getByRole('link', { name: 'Download broken.png', exact: true }),
      ).toBeVisible();
      await page.screenshot({ path: join(output, `${viewport.width}-broken.png`) });
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Open large.png', exact: true }).click();
      await expect(dialog).toContainText('larger than 1 MB');
      await expect(dialog.getByRole('img')).toHaveCount(0);
      // Clicking the overlay closes, rather than navigating away from the group.
      await page.locator('[data-state="open"].fixed.inset-0').click({ position: { x: 2, y: 2 } });
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Open active.svg', exact: true })).toHaveCount(
        0,
      );
      await expect(page.getByRole('button', { name: 'Open page.html', exact: true })).toHaveCount(
        0,
      );
      await page.reload();
      await expect(page.getByRole('button', { name: 'Open build.log', exact: true })).toBeVisible();
      await expect(dialog).toHaveCount(0);
      await page.getByRole('button', { name: 'Open build.log', exact: true }).click();
      await expect(dialog.locator('pre')).toContainText('# literal log');
      await page.keyboard.press('Escape');
      await page.goto(`${base}${route}`);
      await expect(
        page.getByRole('button', { name: 'Open screen.PNG', exact: true }),
      ).toBeVisible();
      await expect(dialog).toHaveCount(0);
      evidence.push({
        viewport,
        route,
        result: 'passed',
        scenarios: [
          'list → group → Artifacts entry',
          'desktop/mobile modal Markdown',
          'Escape/focus restore',
          'PNG decode',
          'modal fits viewport',
          'download exact binary',
          'close button',
          'broken image/download fallback',
          '1 MiB limit',
          'overlay close',
          'SVG/HTML download-only',
          'reload',
          'literal log',
          'direct link without auto-opening',
        ],
      });
      await page.close();
    }
    assert.deepEqual(errors, []);
  }
} finally {
  await browser?.close();
  await fixture.close();
  const paths = [
    'web/src/features/runs/files/ArtifactsTab.tsx',
    'web/src/features/runs/files/ArtifactPreview.tsx',
    'src/feature/artifacts/types/artifacts.ts',
    'src/feature/artifacts/types/views.ts',
    'src/presentation/web/routes/downloads.ts',
    ...readdirSync('dist/web/assets').map((name) => `dist/web/assets/${name}`),
  ];
  writeFileSync(
    join(output, 'evidence.json'),
    JSON.stringify(
      {
        runtime: 'source daemon + production dist/web; isolated fake CLI',
        browserPath:
          process.env.PLAYWRIGHT_BROWSERS_PATH ?? 'Playwright default (environment unset)',
        fingerprints: Object.fromEntries(
          paths.map((path) => [
            path,
            createHash('sha256').update(readFileSync(path)).digest('hex'),
          ]),
        ),
        evidence,
        errors,
      },
      null,
      2,
    ),
  );
  console.log(`Artifact acceptance evidence: ${output}`);
}
