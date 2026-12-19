/** Targeted final-build P.7 acceptance. Run from the checkout root with Node >=24 and
 * the existing PLAYWRIGHT_BROWSERS_PATH. No browser installation or mock web server. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import type { ObservationsView } from '../../src/feature/runs/types/index.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation, progressConfig, worker } from './managed-checks-helpers.ts';
import { failThreeChecks, progressViewports } from './implementation-progress-browser-helpers.ts';
import { agentCalls } from './implementation-continuation-helpers.ts';
import { settle, startRun, until } from './harness.ts';
import { observationsBrowser } from './observations-browser.ts';

const root = resolve(import.meta.dirname, '../..');
// Node 24 also supports the project's source daemon. Record that runtime explicitly;
// never present a source run as evidence for an emitted dist daemon.
const daemonTree = process.argv.includes('--source-daemon') ? 'src' : 'dist';
const entry = (file: string) =>
  join(root, daemonTree, daemonTree === 'src' ? file.replace(/\.js$/, '.ts') : file);
const built = (file: string) => import(pathToFileURL(entry(file)).href);
assert(process.env.PLAYWRIGHT_BROWSERS_PATH, 'Set PLAYWRIGHT_BROWSERS_PATH to existing Chromium');
const [
  { startDaemon },
  { startWebServer },
  { fingerprintTree, currentBuild },
  { chromium, expect },
] = await Promise.all([
  built('app/index.js'),
  built('presentation/web/index.js'),
  built('platform/build/index.js'),
  import('@playwright/test'),
]);
const output = join(root, 'node_modules/.cache/p7-acceptance', String(Date.now()));
mkdirSync(output, { recursive: true });
const scenarios: unknown[] = [];
type Mode = 'off' | 'observe' | 'enforce';
const args = process.argv.slice(2).filter((arg) => arg !== '--source-daemon');
const modes: Mode[] = ['off', 'observe', 'enforce'];
const observationsOnly = args.length === 1 && args[0] === '--observations-only';
assert(
  !args.length ||
    observationsOnly ||
    (args.length === 2 && args[0] === '--mode' && modes.includes(args[1] as Mode)),
  'usage: implementation-progress-browser.ts [--observations-only | --mode off|observe|enforce]',
);
if (observationsOnly) {
  assert.equal(daemonTree, 'dist', 'P.6 acceptance requires the built daemon');
  assert(
    !process.env.AIP_SERVER && !process.env.AIP_TOKEN,
    'Unset AIP_SERVER and AIP_TOKEN for QA',
  );
}
const selected = observationsOnly ? [] : args.length ? [args[1] as Mode] : modes;
const daemon = currentBuild();
const panel = fingerprintTree(join(root, 'dist/web'));
const source = fingerprintTree(join(root, 'src'));
const harnessTree = fingerprintTree(join(root, 'test/daemon'));
const buildId = `${daemon.version}:${source.fingerprint}:${daemon.fingerprint}:${panel.fingerprint}`;
if (process.env.P7_EXPECT_BUILD) assert.equal(buildId, process.env.P7_EXPECT_BUILD);
const browser = await chromium.launch({ headless: true });

async function scenario(mode: Mode) {
  const now = Date.now();
  const f = await executionFixture(progressConfig, null, {
    now: () => now,
    telemetry: true,
    runtime: {
      startDaemon,
      entry: [process.execPath, entry('cli/main.js')],
      temporaryDirectory: join(output, 'runtime'),
    },
  });
  const { h } = f;
  let web: Awaited<ReturnType<typeof startWebServer>> | undefined;
  let client: Awaited<ReturnType<typeof worker>> | undefined;
  const pages: Page[] = [];
  const errors: string[] = [];
  const captures: { image: string; url: string }[] = [];
  const snap = async (page: Page, label: string) => {
    const image = `${mode}-${page.viewportSize()!.width}-${label}.png`;
    await page.screenshot({ path: join(output, image) });
    captures.push({ image, url: page.url() });
  };
  const counts = () => ({ agents: agentCalls(h).map((call) => call.step), checks: f.starts });
  try {
    const { state, group, attempt, token } = await heldImplementation(
      h,
      1,
      true,
      mode,
      mode === 'enforce' ? 0 : 1,
    );
    const runId = state.run.id;
    const args = { runId, group: group.slug, attempt: attempt.seq };
    const read = async () => (await h.call('run_observations', args)) as ObservationsView;
    await h.call('queue_settings', { repository: h.repo, parallel: 2 });
    h.script({ plan: [{ waitFor: h.gate('ordinary'), noReport: true }] });
    const ordinary = await startRun(h, {
      repository: h.repo,
      pipeline: 'feature',
      task: 'Ordinary neighbouring task',
    });
    await until(
      'held neighbouring planner',
      () => agentCalls(h).filter((c) => c.step === 'plan').length === 2,
    );
    const ordinarySlug = (await h.status(ordinary.runId)).groups[0]!.slug;
    const original = counts();
    web = await startWebServer({
      socket: h.socket,
      host: '127.0.0.1',
      port: 0,
      auth: 'none',
      repository: h.repo,
      stateDirectory: h.state,
      assets: join(root, 'dist/web'),
    });
    const base = web.url.split('#')[0];
    const route = `#runs/${runId}/${group.slug}`;
    const stop = (page: Page) =>
      page.getByRole('region', { name: 'Implementation recovery', exact: true });
    const limit = 'The maximum number of continuations has been reached.';
    const select = (page: Page, id: string) => page.locator(`[data-run="${id}"] > button`).click();
    for (const viewport of progressViewports) {
      const page = await browser.newPage({ viewport });
      pages.push(page);
      page.on('pageerror', (error) => errors.push(error.message));
      await page.addInitScript(
        "if (location.protocol === 'http:') localStorage.setItem('aip.web.language', JSON.stringify('en'));",
      );
      await page.goto(`${base}#runs`);
      await expect(page.locator(`[data-run="${runId}"]`)).toBeVisible();
      await snap(page, 'list');
      await select(page, runId);
      await expect(page).toHaveURL(`${base}${route}`);
      await expect(page.locator('body')).toContainText(group.task);
      await expect(stop(page)).toHaveCount(0);
      await snap(page, 'before');
    }

    const before = await read();
    assert.deepEqual(counts(), original);
    client = await worker(h, token);
    await failThreeChecks(f, client, state, group, attempt);
    if (mode === 'enforce') {
      await h.waitFor(
        runId,
        (view) =>
          view.groups[0]?.status === 'needs_human' && view.groups[0].humanOnly === 'request',
      );
      assert.equal(group.singleUnit?.continuation?.stopReason, 'max_continuations');
    }
    const result = await read();
    if (mode === 'off') assert.equal(result.decision, undefined);
    else {
      assert(result.decision?.reason);
      assert.equal(result.decision.class, 'repeated-error');
      assert.deepEqual(result.decision.refs, ['receipt:0', 'receipt:1', 'receipt:2']);
    }
    const row = (await h.status(runId)).groups[0]!;
    const assertDetail = async (page: Page) => {
      await expect(page).toHaveURL(`${base}${route}`);
      await expect(page.locator('body')).toContainText(group.task);
      if (mode === 'enforce') {
        await expect(stop(page)).toBeVisible();
        await expect(
          stop(page).getByText('Implementation recovery stopped', { exact: true }),
        ).toBeVisible();
        const reason = stop(page).getByText(limit, { exact: true });
        await expect(reason).toBeVisible();
        await expect(page.getByRole('button', { name: 'Continue', exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Answer', exact: true })).toHaveCount(0);
        await expect(stop(page).getByRole('button')).toHaveCount(0);
        const box = await reason.boundingBox();
        assert(box && box.x >= 0 && box.x + box.width <= page.viewportSize()!.width + 1);
        assert(await page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'));
        await expect(page.getByRole('button', { name: /auto.?answer/i })).toHaveCount(0);
      } else {
        assert.equal(row.status, 'running');
        await expect(stop(page)).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Answer', exact: true })).toHaveCount(0);
      }
    };
    for (const page of pages) {
      await assertDetail(page);
      await snap(page, 'result');
      await page.reload();
      await assertDetail(page);
      await snap(page, 'reload');
      if (page.viewportSize()!.width === 390)
        await page.getByRole('button', { name: 'Back to the list', exact: true }).click();
      await select(page, ordinary.runId);
      await expect(page).toHaveURL(`${base}#runs/${ordinary.runId}/${ordinarySlug}`);
      await expect(page.locator('body')).toContainText('Ordinary neighbouring task');
      await expect(stop(page)).toHaveCount(0);
      await expect(page.getByText(limit, { exact: true })).toHaveCount(0);
      await snap(page, 'ordinary');
      await page.goto('about:blank');
      await page.goto(`${base}${route}`);
      await assertDetail(page);
      await snap(page, 'direct');
    }
    let readError = '';
    await assert.rejects(
      h.call('run_observations', { ...args, group: 'missing-fixture-group' }),
      (error: Error) => {
        readError = error.message;
        return (
          /scope not found/.test(readError) &&
          !/receipt:|logRef|file:\/\/|workerToken/.test(readError) &&
          !readError.includes(h.repo)
        );
      },
    );
    await h.running.application.services.verificationLogs.sweep([runId], []);
    const missingLogs = await read();
    assert(missingLogs.references.some((r) => r.log === 'unavailable'));
    assert(missingLogs.references.every((r) => !r.logRef));
    assert.deepEqual(missingLogs.decision, result.decision);
    await settle(h);
    assert.deepEqual(counts(), { ...original, checks: 3 });
    assert.deepEqual(errors, []);
    scenarios.push({
      mode,
      before,
      result,
      missingLogs,
      readError,
      counts: counts(),
      captures,
      passed: true,
    });
  } catch (error) {
    for (const page of pages) await snap(page, 'failure').catch(() => undefined);
    scenarios.push({ mode, error: String(error), counts: counts(), captures, passed: false });
    throw error;
  } finally {
    try {
      await Promise.all(pages.map((page) => page.close()));
    } finally {
      try {
        await client?.close();
      } finally {
        try {
          await web?.close();
        } finally {
          await h.close();
        }
      }
    }
  }
}

try {
  if (observationsOnly) {
    try {
      scenarios.push(
        await observationsBrowser(
          browser,
          startWebServer,
          {
            startDaemon,
            entry: [process.execPath, entry('cli/main.js')],
          },
          join(root, 'dist/web'),
          output,
        ),
      );
    } catch (error) {
      scenarios.push({ passed: false, error: String(error) });
      throw error;
    }
  }
  for (const mode of selected) await scenario(mode);
  assert.equal(fingerprintTree(join(root, daemonTree)).fingerprint, daemon.fingerprint);
  assert.deepEqual(fingerprintTree(join(root, 'src')), source);
  assert.deepEqual(fingerprintTree(join(root, 'dist/web')), panel);
  assert.deepEqual(fingerprintTree(join(root, 'test/daemon')), harnessTree);
} finally {
  await browser.close();
  writeFileSync(
    join(output, 'evidence.json'),
    JSON.stringify(
      {
        buildId,
        daemonTree,
        source,
        daemon,
        panel,
        harness: harnessTree,
        chromium: browser.version(),
        observationsOnly,
        selected,
        scenarios,
      },
      null,
      2,
    ),
  );
  console.log(`P.7 browser evidence: ${output}`);
}
