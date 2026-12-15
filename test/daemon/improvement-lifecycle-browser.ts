import { chromium, expect as browserExpect } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  DecisionPreview,
  DecisionReceipt,
} from '../../src/presentation/ipc/contract/index.ts';
import { startWebServer } from '../../src/presentation/web/server.ts';
import type { Harness } from './harness.ts';
import { decisionStates } from './improvement-decision-fixture.ts';
import { browserGate } from './improvement-browser-gate.ts';
import type { createDecisionAuthorization } from '../../src/app/improvements/decisions/authorization.ts';

export function lifecycleAuthority(h: Harness) {
  return (
    h.running.application.services.improvementDecisionContexts as ReturnType<
      typeof createDecisionAuthorization
    >
  ).localPanelAuthority;
}

/** Run before starting the pinned ordinary task: changing the daemon flag requires a restart. */
export async function browserAvailability(
  h: Harness,
  sourceRunId: string,
  action: 'accept' | 'reject',
) {
  const browser = await chromium.launch({ headless: true });
  try {
    await browserGate(h, browser, decisionStates(h)[0]!.id, sourceRunId, action);
  } finally {
    await browser.close();
  }
}

/** Opt-in application acceptance against built assets, never the component fixture server. */
export async function browserDecision(
  h: Harness,
  preview: DecisionPreview,
  action: 'accept' | 'reject',
  sourceRunId: string,
) {
  const browser = await chromium.launch({ headless: true });
  const web = await startWebServer({
    socket: h.socket,
    auth: 'none',
    decisionAuthority: lifecycleAuthority(h),
  });
  const output = join(import.meta.dirname, '../../.aip/qa/improvements', action);
  mkdirSync(output, { recursive: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: 'en-US',
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  const project = encodeURIComponent(h.repo);
  const id = decisionStates(h)[0]!.id;
  const visited: string[] = [];
  async function open(hash: string) {
    visited.push(hash);
    await page.goto(`${web.url}${hash}`);
  }
  async function sourceLoaded() {
    await browserExpect(page).toHaveURL(new RegExp(`#runs/${sourceRunId}$`));
    // This title is rendered from the loaded RunView, not the route or shell.
    await browserExpect(page.locator('h1 span[title]')).toHaveAttribute(
      'title',
      new RegExp(`\\n${sourceRunId}$`),
    );
    await browserExpect(page.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0);
    await browserExpect(
      page.getByRole('heading', { name: 'Improvement decisions', exact: true }),
    ).toHaveCount(0);
  }
  function selectionContext() {
    const hash = new URL(page.url()).hash;
    const params = new URLSearchParams(hash.split('?')[1]);
    browserExpect(params.get('project')).toBe(h.repo);
    browserExpect(params.get('sourceRun')).toBe(sourceRunId);
    browserExpect(params.get('period')).toBe('all');
    browserExpect(Number(params.get('offset') ?? 0)).toBe(0);
    browserExpect(Number(params.get('limit') ?? 25)).toBe(25);
    return hash;
  }
  try {
    await open('#settings/global/improvements');
    await browserExpect(page.locator('body')).toContainText(/improvement/i);
    await page.screenshot({ path: join(output, 'settings-global.png'), fullPage: true });
    await open(`#improvements?project=${project}&status=failed`);
    await browserExpect(page.locator('body')).toContainText(/no |empty/i);
    await page.screenshot({ path: join(output, 'empty.png'), fullPage: true });
    await open(`#runs/${sourceRunId}`);
    await sourceLoaded();
    // The task header is the real entry point; no generated list/card URL is substituted.
    await page.locator(`a[href*="sourceRun=${sourceRunId}"]`).click();
    await browserExpect(page.getByRole('link', { name: id, exact: true })).toBeVisible();
    const selection = selectionContext();
    visited.push(selection);
    await page.getByRole('link', { name: id, exact: true }).click();
    const route = selectionContext();
    browserExpect(route.split('?')[0]).toBe(`#improvements/${encodeURIComponent(id)}`);
    visited.push(route);
    await browserExpect(
      page.getByRole('button', { name: action === 'accept' ? 'Accept' : 'Reject', exact: true }),
    ).toBeEnabled();
    await page.getByRole('button', { name: 'Project policy', exact: true }).click();
    visited.push(new URL(page.url()).hash);
    await browserExpect(page.locator('body')).toContainText(/improvement/i);
    await page.screenshot({ path: join(output, 'settings-project.png'), fullPage: true });
    await page.goBack();
    await browserExpect(page).toHaveURL(`${web.url}${route}`);
    selectionContext();
    await page.getByRole('link', { name: `Source task ${sourceRunId}`, exact: true }).click();
    await sourceLoaded();
    visited.push(new URL(page.url()).hash);
    await page.screenshot({ path: join(output, 'ordinary-source.png'), fullPage: true });
    await page.goBack();
    await browserExpect(page).toHaveURL(`${web.url}${route}`);
    selectionContext();
    await page.getByRole('link', { name: 'Back to selection', exact: true }).click();
    await browserExpect(page).toHaveURL((url) => url.hash.split('?')[0] === '#improvements');
    selectionContext();
    await page.getByRole('link', { name: id, exact: true }).click();
    await page.reload();
    await browserExpect(page).toHaveURL(`${web.url}${route}`);
    selectionContext();
    await browserExpect(page.getByRole('button', { name: 'Accept', exact: true })).toBeEnabled();
    await page.screenshot({ path: join(output, 'card-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await browserExpect
      .poll(() =>
        page.locator('main').evaluate((element) => element.scrollWidth <= element.clientWidth),
      )
      .toBe(true);
    await page.locator('main').screenshot({ path: join(output, 'card-mobile.png') });
    await page
      .getByRole('button', { name: action === 'accept' ? 'Accept' : 'Reject', exact: true })
      .click();
    await browserExpect(
      page.getByRole('button', { name: 'Confirm this operation', exact: true }),
    ).toBeEnabled();
    await page.screenshot({ path: join(output, 'pending-mobile.png'), fullPage: true });
    await page.getByRole('button', { name: 'Confirm this operation', exact: true }).click();
    await browserExpect(
      page.getByRole('status').filter({ hasText: /^Saved receipt:/ }),
    ).toBeVisible();
    await page.screenshot({ path: join(output, 'receipt-mobile.png'), fullPage: true });
    const receipts = (await h.call('improvement_decision_history', {
      repository: h.repo,
      proposalId: preview.proposalId,
    })) as DecisionReceipt[];
    if (receipts.length !== 1 || receipts[0]!.action !== action)
      throw new Error('Missing exact browser decision receipt');
    if (errors.length) throw new Error(errors.join('\n'));
    writeFileSync(
      join(output, 'result.json'),
      JSON.stringify({ url: web.url, visited, action, receipt: receipts[0], errors }, null, 2),
    );
    return receipts[0]!;
  } catch (error) {
    await page.screenshot({ path: join(output, 'failure.png'), fullPage: true });
    writeFileSync(
      join(output, 'failure.txt'),
      `${error}\n${errors.join('\n')}\n${await page.locator('body').innerText()}`,
    );
    throw error;
  } finally {
    await browser.close();
    await web.close();
  }
}
