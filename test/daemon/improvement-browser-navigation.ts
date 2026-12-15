import { expect, type Page } from '@playwright/test';
import type { Harness } from './harness.ts';
import type { BrowserEvidence } from './improvement-browser-evidence.ts';

export async function noPageOverflow(page: Page) {
  await expect
    .poll(() =>
      page.locator('html').evaluate((element) => element.scrollWidth <= element.clientWidth),
    )
    .toBe(true);
}

export async function sourceLoaded(page: Page, sourceRunId: string) {
  await expect(page).toHaveURL(new RegExp(`#runs/${sourceRunId}$`));
  await expect(page.locator('h1 span[title]')).toHaveAttribute(
    'title',
    new RegExp(`\\n${sourceRunId}$`),
  );
  await expect(page.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0);
  await expect(
    page.getByRole('heading', { name: 'Improvement decisions', exact: true }),
  ).toHaveCount(0);
}

export async function openMenu(page: Page) {
  if (page.viewportSize()!.width < 768)
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
}

/** Every entry is clicked; direct addresses are reserved for bookmarks and failure cases. */
export async function enabledNavigation(
  h: Harness,
  page: Page,
  url: string,
  id: string,
  sourceRunId: string,
  evidence: BrowserEvidence,
) {
  const width = page.viewportSize()!.width;
  const open = (hash: string) => page.goto(`${url}${hash}`).then(() => undefined);
  await evidence.step(`on/${width}/menu to list`, async () => {
    await open(`#runs/${sourceRunId}`);
    await sourceLoaded(page, sourceRunId);
    await openMenu(page);
    await page.locator('a[href="#improvements"]').click();
    await expect(page).toHaveURL(/#improvements(?:\?|$)/);
    const project = page.getByRole('combobox', { name: 'Project', exact: true });
    await expect(project).toBeVisible();
    await project.selectOption(h.repo);
    await expect(page.getByRole('link', { name: id, exact: true })).toBeVisible();
    await noPageOverflow(page);
    await evidence.screenshot(`on-${width}-menu-list`);
    await page.getByRole('link', { name: id, exact: true }).click();
    // This real control selects the card's project for subsequent project settings.
    await page.getByRole('button', { name: 'Project policy', exact: true }).click();
    await expect(page).toHaveURL(/#settings\/project\/improvements$/);
  });
  for (const scope of ['global', 'project']) {
    await evidence.step(`on/${width}/${scope} settings to selection`, async () => {
      await open(`#settings/${scope}/general`);
      await page.locator(`a[href="#settings/${scope}/improvements"]`).click();
      await expect(page.locator('[data-group="improvements"]')).toBeVisible();
      await evidence.screenshot(`on-${width}-settings-${scope}`);
      await page.getByRole('link', { name: 'Research history', exact: true }).click();
      await expect(page).toHaveURL(/#improvements(?:\?|$)/);
      if (scope === 'project')
        expect(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('project')).toBe(
          h.repo,
        );
      await noPageOverflow(page);
    });
  }
  await evidence.step(`on/${width}/source card reload selection source`, async () => {
    await open(`#runs/${sourceRunId}`);
    await sourceLoaded(page, sourceRunId);
    await page.locator(`a[href*="sourceRun=${sourceRunId}"]`).click();
    const selection = new URL(page.url()).hash;
    const params = new URLSearchParams(selection.split('?')[1]);
    expect(params.get('project')).toBe(h.repo);
    expect(params.get('sourceRun')).toBe(sourceRunId);
    expect(params.get('pipeline')).toBe('feature');
    params.set('limit', params.get('limit') ?? '25');
    await expect(page.getByRole('link', { name: id, exact: true })).toBeVisible();
    await evidence.screenshot(`on-${width}-selection`);
    await page.getByRole('link', { name: id, exact: true }).click();
    const card = page.url();
    await page.reload();
    await expect(page).toHaveURL(card);
    await expect(page.getByRole('button', { name: 'Accept', exact: true })).toBeEnabled();
    await noPageOverflow(page);
    await evidence.screenshot(`on-${width}-card-reload`);
    await page.getByRole('link', { name: 'Back to selection', exact: true }).click();
    await expect(page).toHaveURL((value) => {
      const returned = new URLSearchParams(value.hash.split('?')[1]);
      returned.set('limit', returned.get('limit') ?? '25');
      return (
        value.hash.split('?')[0] === '#improvements' && returned.toString() === params.toString()
      );
    });
    await page.getByRole('link', { name: id, exact: true }).click();
    await page.getByRole('link', { name: `Source task ${sourceRunId}`, exact: true }).click();
    await sourceLoaded(page, sourceRunId);
    await noPageOverflow(page);
    await evidence.screenshot(`on-${width}-ordinary-source`);
  });
}
