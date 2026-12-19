import assert from 'node:assert/strict';
import { join } from 'node:path';
import { expect, type Browser, type Page } from '@playwright/test';
import type { startWebServer } from '../../src/presentation/web/index.ts';
import { CONFIG } from '../feature/runs/review/helpers.ts';
import { harness, settle, startRun, until } from './harness.ts';
import { agentCalls } from './implementation-continuation-helpers.ts';
import { progressViewports } from './implementation-progress-browser-helpers.ts';
import { readObservationsClients } from './observations-read-clients.ts';

/** P.6-only sibling to P.7's scenario, using the same built pair and evidence directory. */
export async function observationsBrowser(
  browser: Browser,
  startWeb: typeof startWebServer,
  runtime: NonNullable<Parameters<typeof harness>[3]>,
  assets: string,
  output: string,
) {
  const config = CONFIG.replace(
    'runtime: opencode, model: anthropic/sonnet',
    'runtime: claude, model: sonnet',
  );
  const h = await harness(config, {}, {}, { ...runtime, cliState: true });
  let web: Awaited<ReturnType<typeof startWebServer>> | undefined;
  const pages: Page[] = [];
  const captures: { image: string; url: string }[] = [];
  const errors: string[] = [];
  const snap = async (page: Page, label: string) => {
    const image = `observations-${page.viewportSize()!.width}-${label}.png`;
    await page.screenshot({ path: join(output, image) });
    captures.push({ image, url: page.url() });
  };
  try {
    await h.call('queue_settings', { repository: h.repo, parallel: 2 });
    const held = { noReport: true, waitFor: h.gate('observations-browser') };
    h.script({
      plan: [{}, {}],
      code: [
        {
          ...held,
          cliEvents: [
            {
              event: {
                type: 'assistant',
                message: {
                  content: [
                    {
                      type: 'tool_use',
                      id: 'one-read',
                      name: 'Read',
                      input: { path: '/private/hidden' },
                    },
                  ],
                },
              },
            },
          ],
        },
        held,
      ],
    });
    const scopeFor = async (title: string, enabled: boolean) => {
      const { runId } = await startRun(h, {
        repository: h.repo,
        pipeline: 'feature',
        task: title,
        ...(enabled
          ? {
              singleUnit: {
                v: 1,
                stepId: 'code',
                unitId: 'one',
                planRevision: 'p1',
                unitRevision: 'u1',
                inputRev: 'i1',
                budgetMs: 100000,
              },
              progressObservations: { v: 1 },
            }
          : {}),
      });
      const state = h.running.application.services.runs.states.get(runId);
      const group = state.groups[0]!;
      await until(`held attempt: ${title}`, () =>
        group.attempts.some(
          (attempt) =>
            attempt.stepId === 'code' &&
            (enabled ? attempt.observations?.activity.read === 1 : attempt.status === 'running'),
        ),
      );
      const attempt = group.attempts.find((one) => one.stepId === 'code')!;
      return { runId, group: group.slug, attempt: attempt.seq };
    };
    const observedTask = 'P6 observations only';
    const ordinaryTask = 'P6 ordinary neighbour';
    const observed = await scopeFor(observedTask, true);
    const ordinary = await scopeFor(ordinaryTask, false);
    const counts = () => agentCalls(h).map((call) => call.step);
    await until(
      'both writers launched',
      () => counts().filter((step) => step === 'code').length === 2,
    );
    const initial = counts();
    web = await startWeb({
      socket: h.socket,
      host: '127.0.0.1',
      port: 0,
      auth: 'none',
      repository: h.repo,
      stateDirectory: h.state,
      assets,
    });
    const base = web.url.split('#')[0];
    const route = (scope: typeof observed) => `${base}#runs/${scope.runId}/${scope.group}`;
    const select = (page: Page, id: string) => page.locator(`[data-run="${id}"] > button`).click();
    const unchanged = async (page: Page, scope: typeof observed, task: string) => {
      await expect(page).toHaveURL(route(scope));
      await expect(page.locator('body')).toContainText(task);
      await expect(
        page.getByRole('region', { name: 'Implementation recovery', exact: true }),
      ).toHaveCount(0);
      for (const role of ['tab', 'region', 'link', 'button', 'textbox'] as const)
        await expect(
          page.getByRole(role, { name: /^(?:attempt |progress )?observations$/i }),
        ).toHaveCount(0);
      assert(await page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'));
    };
    for (const viewport of progressViewports) {
      const page = await browser.newPage({ viewport });
      pages.push(page);
      page.on('pageerror', (error) => errors.push(error.message));
      await page.addInitScript(
        "if (location.protocol === 'http:') localStorage.setItem('aip.web.language', JSON.stringify('en'));",
      );
      await page.goto(`${base}#runs`);
      await select(page, observed.runId);
      await unchanged(page, observed, observedTask);
      await snap(page, 'before-reads');
    }
    const views = {
      observed: await readObservationsClients(h, runtime.entry[1]!, observed),
      ordinary: await readObservationsClients(h, runtime.entry[1]!, ordinary),
      empty: await readObservationsClients(h, runtime.entry[1]!, {
        runId: observed.runId,
        group: observed.group,
        step: 'qa', // A real pipeline step, not reached while the writer is held.
      }),
    };
    assert.equal(views.observed.status, 'observed');
    assert.equal(views.observed.observations?.activity.read, 1);
    assert.equal(views.observed.decision, undefined);
    assert.equal(views.ordinary.status, 'off');
    assert.equal(views.ordinary.observations, null);
    assert.equal(views.empty.status, 'empty');
    assert.equal(views.empty.attempt, null);
    assert.equal(views.empty.observations, null);
    let refusal = '';
    await assert.rejects(
      h.call('run_observations', { ...observed, group: 'unrelated-scope' }),
      (error: Error) => {
        refusal = error.message;
        return (
          /observation scope not found/.test(refusal) &&
          !/file:\/\/|workerToken|logRef|\/private\/hidden/.test(refusal)
        );
      },
    );
    for (const page of pages) {
      await unchanged(page, observed, observedTask);
      await snap(page, 'after-reads');
      await page.reload();
      await unchanged(page, observed, observedTask);
      await snap(page, 'reload');
      if (page.viewportSize()!.width === 390)
        await page.getByRole('button', { name: 'Back to the list', exact: true }).click();
      await select(page, ordinary.runId);
      await unchanged(page, ordinary, ordinaryTask);
      await expect(
        page.getByRole('region', { name: 'Managed implementation', exact: true }),
      ).toHaveCount(0);
      await snap(page, 'ordinary');
      await page.goto('about:blank');
      await page.goto(route(observed));
      await unchanged(page, observed, observedTask);
      await snap(page, 'direct');
    }
    await settle(h);
    assert.deepEqual(counts(), initial);
    assert.deepEqual(errors, []);
    return { passed: true, views, refusal, starts: initial, captures };
  } catch (error) {
    await Promise.all(pages.map((page) => snap(page, 'failure').catch(() => undefined)));
    throw error;
  } finally {
    try {
      await Promise.all(pages.map((page) => page.close()));
    } finally {
      try {
        await web?.close();
      } finally {
        await h.close();
      }
    }
  }
}
