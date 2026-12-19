/** P.10 final-build acceptance, not the mock panel: node test/daemon/managed-evidence-browser.ts.
 * Requires the emitted daemon/panel and Chromium in PLAYWRIGHT_BROWSERS_PATH. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect, type Page } from '@playwright/test';
import { singleUnitScope, type Attempt } from '../../src/feature/runs/types/index.ts';
import type { WorkerCheckResult } from '../../src/feature/runs/types/verification/worker.ts';
import { executionFixture } from './managed-checks-execution.ts';
import { heldImplementation } from './managed-checks-helpers.ts';
import { codeCalls, expire, writerFor } from './implementation-continuation-helpers.ts';
import { writers } from './implementation-supervisor.ts';
import { settle, startRun, until } from './harness.ts';
import {
  evidenceConfig,
  evidencePanel,
  operatorView,
  protectedCommands,
  readerCannotPause,
} from './managed-evidence-http.ts';
import { progressViewports } from './implementation-progress-browser-helpers.ts';

const root = resolve(import.meta.dirname, '../..');
const entry = (file: string) => join(root, 'dist', file);
for (const file of ['cli/main.js', 'app/index.js', 'web/index.html'])
  assert(existsSync(entry(file)), `Missing built ${file}; run the build in the permitted QA step`);
const built = (file: string) => import(pathToFileURL(entry(file)).href);
const replacement = pathToFileURL(join(import.meta.dirname, 'implementation-supervisor.ts')).href;
assert(process.env.PLAYWRIGHT_BROWSERS_PATH, 'Point PLAYWRIGHT_BROWSERS_PATH at existing Chromium');
assert(!process.env.AIP_SERVER && !process.env.AIP_TOKEN, 'Unset AIP_SERVER and AIP_TOKEN for QA');
// Substitute only the supervisor's tree-exit proof for gated fake writers.
registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    if (url !== pathToFileURL(entry('feature/agents/services/supervisor.js')).href) return loaded;
    const source =
      typeof loaded.source === 'string'
        ? loaded.source
        : Buffer.from(loaded.source as Uint8Array).toString('utf8');
    assert(source.includes('export function launchProcess('), 'Expected built supervisor');
    return {
      ...loaded,
      source:
        source.replace('export function launchProcess(', 'function nativeLaunchProcess(') +
        `\nimport { controlledLaunch } from ${JSON.stringify(replacement)};\n` +
        'export function launchProcess(...args) { return controlledLaunch(nativeLaunchProcess, ...args); }\n',
    };
  },
});

const [{ startDaemon }, { startWebServer }, { currentBuild, fingerprintTree }] = await Promise.all([
  built('app/index.js'),
  built('presentation/web/index.js'),
  built('platform/build/index.js'),
]);
const output = join(root, 'node_modules/.cache/p10-acceptance', String(Date.now()));
mkdirSync(output, { recursive: true });
const captures: { image: string; route: string }[] = [];
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const builds = () => ({
  daemon: currentBuild(),
  emittedTree: fingerprintTree(entry('')),
  panel: fingerprintTree(entry('web')),
  source: fingerprintTree(join(root, 'src')),
  panelSource: fingerprintTree(join(root, 'web/src')),
  harness: fingerprintTree(join(root, 'test/daemon')),
  fakeAgents: fingerprintTree(join(root, 'test/fakes')),
  node: process.version,
  head: git('rev-parse', 'HEAD'),
  trackedDiffSha256: sha256(git('diff', '--binary', 'HEAD')),
});
const build = builds();
let result: unknown;
const browser = await chromium.launch({ headless: true });

async function snap(page: Page, label: string) {
  const image = `${page.viewportSize()!.width}-${label}.png`;
  await page.screenshot({ path: join(output, image) });
  captures.push({ image, route: new URL(page.url()).hash });
}

const fixtureOutput = { stdout: `${'x'.repeat(16_383)}é\nlast diagnostic\n`, stderr: '' };
const currentOutput = { stdout: 'new check\n', stderr: `${'y'.repeat(16_383)}é\nnew diagnostic\n` };
async function scenario() {
  let now = Date.now();
  const f = await executionFixture(evidenceConfig, null, {
    environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
    now: () => now,
    outputForCheck: (index) => (index === 0 ? fixtureOutput : currentOutput),
    runtime: { startDaemon, entry: [process.execPath, entry('cli/main.js')] },
  });
  const { h } = f;
  let web: Awaited<ReturnType<typeof startWebServer>> | undefined;
  try {
    const { state, group, attempt, token } = await heldImplementation(h, 1, true, 'observe');
    const runId = state.run.id;
    await until('initial writer session has been persisted', () => !!attempt.sessionId);
    const check = async (owner: Attempt, workerToken: string, exit: number) => {
      const index = f.starts;
      const { receiptId } = (await h.call('worker_check_request', {
        token: workerToken,
        singleUnit: singleUnitScope(state, group, owner),
        checkId: 'gate',
      })) as WorkerCheckResult;
      await f.finish(index, exit);
      await until(
        'receipt durably finished and released',
        () =>
          f.releases === index + 1 &&
          state.verificationReceipts?.some(
            (item) => item.id === receiptId && item.status === (exit ? 'failed' : 'passed'),
          ) === true,
      );
      return receiptId;
    };
    const previous = await check(attempt, token, 1);
    const held = {
      noReport: true,
      waitFor: h.gate('replacement'),
      usage: [{ input: 5, output: 7 }],
    };
    h.script({ plan: [{ waitFor: h.gate('ordinary'), noReport: true }], code: [{}, held] });
    now += 1000;
    await expire(h, runId, attempt.seq);
    await until('old writer stopping', () => writerFor(h, 0).stopped);
    await writerFor(h, 0).proveExit();
    await until(
      'replacement has its own session/token',
      () => codeCalls(h).length === 2 && !!group.attempts.at(-1)?.sessionId,
    );
    const replacementAttempt = group.attempts.at(-1)!;
    assert.notEqual(replacementAttempt.seq, attempt.seq);
    const current = await check(replacementAttempt, codeCalls(h)[1]!.workerToken, 0);
    await h.call('queue_settings', { repository: h.repo, parallel: 2 });
    const ordinary = await startRun(h, {
      repository: h.repo,
      pipeline: 'ordinary',
      task: 'Legacy neighbouring task',
    });
    const panel = await evidencePanel(h, startWebServer, entry('web'));
    web = panel.web;
    const { base } = panel;
    const admin = await panel.signIn('operator');
    const viewer = await panel.signIn('reader');
    const path = `/api/runs/${runId}/groups/${group.slug}/steps/code`;
    const dimensions: unknown[] = [];
    let savedHash = '';
    let currentHref = '';
    for (const viewport of progressViewports) {
      const page = await browser.newPage({ viewport });
      try {
        await page.context().addCookies([admin.cookie]);
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.addInitScript(
          "if (location.protocol === 'http:') localStorage.setItem('aip.web.language', JSON.stringify('en'));",
        );
        const select = (id: string) => page.locator(`[data-run="${id}"] > button`).click();
        const saved = page.getByRole('region', { name: 'Saved check output' });
        const stdout = saved.getByRole('region', { name: 'Standard output (stdout)' });
        const stderr = saved.getByRole('region', { name: 'Standard error (stderr)' });
        const readLink = page.getByRole('link', {
          name: `Open output for gate (attempt #${attempt.seq})`,
          exact: true,
        });
        const oldRow = page.getByRole('button', {
          name: new RegExp(`^Attempt #?${attempt.seq}(?:\\D|$)`, 'i'),
        });
        const requests: { receipt: string; stream: string; offset: number; status: number }[] = [];
        let failOnce = true;
        await page.route('**/artifacts/check-output?*', async (route) => {
          const query = new URL(route.request().url()).searchParams;
          if (query.get('receiptId') === previous && query.get('stream') === 'stdout' && failOnce) {
            failOnce = false;
            await route.abort('failed');
          } else await route.continue();
        });
        page.on('response', (response) => {
          if (!response.url().includes('/artifacts/check-output?')) return;
          const query = new URL(response.url()).searchParams;
          const receipt = query.get('receiptId')!;
          const seq =
            receipt === previous
              ? attempt.seq
              : receipt === current
                ? replacementAttempt.seq
                : undefined;
          if (seq === undefined || query.get('attempt') !== String(seq))
            errors.push('Read requested a different receipt or attempt');
          requests.push({
            receipt,
            stream: query.get('stream')!,
            offset: Number(query.get('offset')),
            status: response.status(),
          });
        });
        await page.goto(`${base}#runs`);
        await select(runId);
        await expect(page).toHaveURL(new RegExp(`#runs/${runId}/${group.slug}(?:[/?]|$)`));
        await page.getByRole('tab', { name: 'Log', exact: true }).click();
        const currentLink = page.getByRole('link', {
          name: `Open output for gate (attempt #${replacementAttempt.seq})`,
          exact: true,
        });
        const newRow = page.getByRole('button', {
          name: new RegExp(`^Attempt #?${replacementAttempt.seq}(?:\\D|$)`, 'i'),
        });
        await expect(newRow).toBeVisible();
        if ((await newRow.getAttribute('aria-expanded')) !== 'true') await newRow.click();
        await expect(currentLink.locator('..')).toContainText('Result: Passed');
        currentHref = new URL((await currentLink.getAttribute('href'))!, base).href;
        const currentQuery = new URLSearchParams(new URL(currentHref).hash.split('?')[1]);
        assert.equal(currentQuery.get('attempt'), String(replacementAttempt.seq));
        assert.equal(currentQuery.get('receipt'), current);
        await currentLink.click();
        await expect(page).toHaveURL(currentHref);
        await expect(
          saved.getByRole('heading', {
            name: `gate · attempt #${replacementAttempt.seq}`,
            exact: true,
          }),
        ).toBeFocused();
        const moreStderr = stderr.getByRole('button', { name: /^Read more:/ });
        await expect(moreStderr).toBeEnabled();
        assert(!(await stderr.locator('pre').textContent())!.includes('new diagnostic'));
        await moreStderr.click();
        await expect(stderr).toContainText('End of saved stream');
        assert.equal(await stderr.locator('pre').textContent(), currentOutput.stderr);
        await snap(page, 'current-stderr-eof');
        await saved
          .getByRole('link', { name: `Back to attempt #${replacementAttempt.seq}`, exact: true })
          .click();
        await expect(oldRow).toBeVisible();
        if ((await oldRow.getAttribute('aria-expanded')) !== 'true') await oldRow.click();
        await expect(readLink).toBeVisible();
        await expect(readLink.locator('..')).toContainText('Result: Failed');
        const href = await readLink.getAttribute('href');
        assert(href);
        const evidenceUrl = new URL(href, base);
        savedHash = evidenceUrl.hash;
        const query = new URLSearchParams(evidenceUrl.hash.split('?')[1]);
        assert.equal(query.get('tab'), 'artifacts');
        assert.equal(query.get('receipt'), previous);
        assert.equal(query.get('attempt'), String(attempt.seq));
        assert.equal(evidenceUrl.hash.split('?')[0], `#runs/${runId}/${group.slug}/code`);
        await readLink.click();
        await expect(page).toHaveURL(evidenceUrl.href);
        const heading = saved.getByRole('heading', {
          name: `gate · attempt #${attempt.seq}`,
          exact: true,
        });
        await expect(heading).toBeFocused();
        await expect(stdout.getByRole('alert')).toBeVisible();
        await snap(page, 'retry-read');
        const retry = stdout.getByRole('button', { name: 'Read again', exact: true });
        await retry.focus();
        await page.keyboard.press('Enter');
        await expect(stderr).toContainText('The saved stream is empty.');
        const more = stdout.getByRole('button', { name: /^Read more:/ });
        await expect(more).toBeEnabled();
        assert(!(await stdout.locator('pre').textContent())!.includes('last diagnostic'));
        await snap(page, 'first-window');
        await more.focus();
        await page.keyboard.press('Enter');
        await expect(stdout).toContainText('End of saved stream');
        assert.equal(await stdout.locator('pre').textContent(), fixtureOutput.stdout);
        await stdout.locator('pre').focus();
        await expect(stdout.locator('pre')).toBeFocused();
        assert(await page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'));
        await snap(page, 'last-window');
        await page.reload();
        await expect(page).toHaveURL(evidenceUrl.href);
        await expect(more).toBeEnabled();
        const back = saved.getByRole('link', {
          name: `Back to attempt #${attempt.seq}`,
          exact: true,
        });
        await back.focus();
        await page.keyboard.press('Enter');
        await expect(readLink).toBeVisible();
        await expect(oldRow).toBeFocused();
        await readLink.click();
        await expect(heading).toBeVisible();
        await page.goBack();
        await expect(readLink).toBeVisible();
        await page.goto('about:blank');
        await page.goto(evidenceUrl.href);
        await expect(more).toBeEnabled();
        await snap(page, 'direct');
        const invalidUrl = evidenceUrl.href.replace(
          `attempt=${attempt.seq}`,
          `attempt=${replacementAttempt.seq}`,
        );
        assert.notEqual(invalidUrl, evidenceUrl.href);
        await page.goto(invalidUrl);
        await expect(
          page
            .getByRole('alert')
            .filter({ hasText: 'No evidence matches this run, group, step and attempt.' }),
        ).toBeVisible();
        await expect(saved).toHaveCount(0);
        // A bad coordinate must not silently fetch the latest attempt's receipt.
        if (viewport.width === 390)
          await page.getByRole('button', { name: 'Back to the list', exact: true }).click();
        await select(ordinary.runId);
        await page.getByRole('tab', { name: 'Task', exact: true }).click();
        await expect(page.getByRole('region', { name: 'Task', exact: true })).toContainText(
          'Legacy neighbouring task',
        );
        await expect(saved).toHaveCount(0);
        await expect(page.getByRole('region', { name: 'Operator actions' })).toHaveCount(0);
        await snap(page, 'ordinary-neighbour');
        assert(
          requests.some(
            (item) =>
              item.receipt === previous &&
              item.stream === 'stdout' &&
              item.offset === 16_384 &&
              item.status === 200,
          ),
        );
        assert(
          requests.some(
            (item) =>
              item.receipt === current &&
              item.stream === 'stderr' &&
              item.offset === 16_384 &&
              item.status === 200,
          ),
        );
        assert.deepEqual(errors, []);
        dimensions.push({ viewport, receipt: previous, current, attempt: attempt.seq, requests });
      } catch (error) {
        await snap(page, 'failure').catch(() => undefined);
        throw error;
      } finally {
        await page.close();
      }
    }
    // The viewer can read exactly the same historical receipt, but cannot issue
    // even an action the operator was allowed to submit at the same revision.
    const viewerPage = await browser.newPage({ viewport: progressViewports[1] });
    let readerStatus: number;
    try {
      await viewerPage.context().addCookies([viewer.cookie]);
      await viewerPage.addInitScript(
        "if (location.protocol === 'http:') localStorage.setItem('aip.web.language', JSON.stringify('ru'));",
      );
      await viewerPage.goto(`${base}${savedHash}`);
      await expect(viewerPage).toHaveURL(`${base}${savedHash}`);
      const saved = viewerPage.getByRole('region', { name: 'Сохранённый вывод проверки' });
      await expect(
        saved.getByRole('heading', { name: `gate · попытка №${attempt.seq}` }),
      ).toBeVisible();
      await expect(
        saved.getByRole('region', { name: 'Стандартный поток ошибок (stderr)' }),
      ).toContainText('Сохранённый поток пуст.');
      const stdout = saved.getByRole('region', { name: 'Стандартный вывод (stdout)' });
      await stdout.getByRole('button', { name: /^Читать дальше:/ }).click();
      await expect(stdout).toContainText('Конец сохранённого потока');
      assert.equal(await stdout.locator('pre').textContent(), fixtureOutput.stdout);
      const beforeDenial = await operatorView(admin, path);
      assert(beforeDenial.actions.includes('pause'));
      readerStatus = await readerCannotPause(viewer, path, beforeDenial.revision);
      assert.equal(state.run.hold, null);
      assert.equal((await operatorView(admin, path)).revision, beforeDenial.revision);
      await snap(viewerPage, 'ru-reader');
    } finally {
      await viewerPage.close();
    }
    // Simulate actual loss of one persisted stderr object, not a browser-only mock.
    const currentReceipt = state.verificationReceipts!.find((item) => item.id === current)!;
    const manifest = JSON.parse(
      readFileSync(join(h.state, 'verification-logs', runId, currentReceipt.logRef), 'utf8'),
    ) as { chunks: { stderr: { uri: string }[] } };
    unlinkSync(new URL(manifest.chunks.stderr.at(-1)!.uri));
    for (const viewport of progressViewports) {
      const page = await browser.newPage({ viewport });
      try {
        await page.context().addCookies([admin.cookie]);
        await page.addInitScript(
          "if (location.protocol === 'http:') localStorage.setItem('aip.web.language', JSON.stringify('en'));",
        );
        await page.goto(currentHref);
        const saved = page.getByRole('region', { name: 'Saved check output' });
        await expect(saved.getByRole('status')).toHaveText('Saved output is unavailable.');
        await expect(saved.getByText('The saved stream is empty.')).toHaveCount(0);
        await snap(page, 'unavailable-stderr');
      } finally {
        await page.close();
      }
    }
    assert.equal(currentReceipt.status, 'passed');
    assert.equal(f.starts, 2);
    const previousRevision = (await operatorView(admin, path)).revision;
    now += 1000;
    await expire(h, runId, replacementAttempt.seq);
    await until('replacement fenced', () => writerFor(h, 1).stopped);
    await writerFor(h, 1).proveExit();
    await until(
      'actual protected continuation stop',
      () =>
        group.humanOnly === 'request' &&
        group.singleUnit?.continuation?.stopReason === 'max_continuations',
    );
    const wallet = structuredClone(group.singleUnit);
    const commands = await protectedCommands(admin, path, previousRevision);
    const reconnected = await panel.signIn('operator');
    assert.deepEqual(await reconnected.request(`${path}/operator`, commands.pause), commands.ack);
    assert.equal((await operatorView(reconnected, path)).revision, commands.ack.data.revision);
    assert.equal(state.run.hold, 'paused');
    await settle(h);
    assert.deepEqual(group.singleUnit, wallet);
    assert.deepEqual(group.decisions, []);

    const editor = await browser.newPage({ viewport: progressViewports[0] });
    const snapshot = (run: typeof state.run) =>
      structuredClone({
        progress: run.implementationProgress,
        plan: run.unitPlan,
        continuation: run.implementationContinuation,
        pipelines: run.config.pipelines,
      });
    const olderPolicy = snapshot(state.run);
    try {
      await editor.context().addCookies([admin.cookie]);
      await editor.addInitScript(
        "if (location.protocol === 'http:') localStorage.setItem('aip.web.language', JSON.stringify('en'));",
      );
      await h.call('queue_settings', { repository: h.repo, parallel: 4 });
      h.script({ plan: [{ waitFor: h.gate('rollout-snapshot'), noReport: true }] });
      const enqueue = async (task: string) => {
        const run = await startRun(h, { repository: h.repo, pipeline: 'feature', task });
        return h.running.application.services.runs.states.get(run.runId).run;
      };
      await editor.goto(`${base}#pipelines/feature`);
      const toggle = editor.getByRole('switch', { name: 'Managed implementation', exact: true });
      await expect(toggle).not.toBeChecked();
      const save = async () => {
        const [response] = await Promise.all([
          editor.waitForResponse(
            (response) =>
              new URL(response.url()).pathname === '/api/config/pipelines/feature' &&
              response.request().method() === 'PUT',
          ),
          editor.getByRole('button', { name: 'Save', exact: true }).click(),
        ]);
        const result = await response.json();
        assert(
          response.ok(),
          `pipeline write returned ${response.status()}: ${JSON.stringify(result)}`,
        );
        assert.equal(result.ok, true);
        await expect(editor).toHaveURL(/#pipelines\/feature(?:[/?]|$)/);
      };
      await toggle.click();
      const criteria = editor.getByRole('textbox', { name: /^Planning criteria/ });
      await criteria.fill('Retain the public byte format');
      await editor.getByRole('checkbox', { name: 'npm test', exact: true }).check();
      await save();
      await editor.reload();
      await expect(toggle).toBeChecked();
      const observed = await enqueue('New snapshot with managed observe');
      assert.equal(observed.implementationProgress?.mode, 'observe');
      assert.equal(observed.unitPlan?.stepId, 'code');
      const observedPolicy = snapshot(observed);
      await expect(criteria).toHaveValue('Retain the public byte format');
      assert.deepEqual(snapshot(state.run), olderPolicy);
      await snap(editor, 'editor-observe');
      const writes: string[] = [];
      editor.on('request', (request) => {
        if (
          request.method() === 'PUT' &&
          new URL(request.url()).pathname.startsWith('/api/config/pipelines/')
        )
          writes.push(request.url());
      });
      await criteria.fill('Unsaved draft criteria');
      const ordinaryPipeline = editor
        .getByRole('list', { name: 'pipeline', exact: true })
        .getByTitle('ordinary', { exact: true });
      const leave = editor.getByRole('alertdialog', { name: 'Leave without saving?' });
      await ordinaryPipeline.click();
      await expect(leave).toBeVisible();
      await snap(editor, 'editor-draft-confirm');
      await leave.getByRole('button', { name: 'Stay', exact: true }).click();
      await expect(criteria).toHaveValue('Unsaved draft criteria');
      await ordinaryPipeline.click();
      await leave.getByRole('button', { name: 'Leave', exact: true }).click();
      await expect(editor).toHaveURL(/#pipelines\/ordinary(?:[/?]|$)/);
      await editor
        .getByRole('list', { name: 'pipeline', exact: true })
        .getByTitle('feature', { exact: true })
        .click();
      await expect(criteria).toHaveValue('Retain the public byte format');
      assert.deepEqual(writes, []);
      assert.deepEqual(snapshot(observed), observedPolicy);
      assert.deepEqual(snapshot(state.run), olderPolicy);
      await toggle.click();
      await save();
      await editor.reload();
      await expect(toggle).not.toBeChecked();
      const disabled = await enqueue('New snapshot after disabling managed implementation');
      assert.equal(disabled.implementationProgress ?? null, null);
      assert.equal(disabled.unitPlan ?? null, null);
      assert.deepEqual(snapshot(observed), observedPolicy);
      assert.deepEqual(snapshot(state.run), olderPolicy);
      assert.deepEqual(group.singleUnit, wallet);
      await snap(editor, 'editor-off');
      await settle(h);
      assert.equal(f.starts, 2);
      assert.equal(codeCalls(h).length, 2);
      return {
        dimensions,
        authority: {
          readerStatus,
          stale: commands.stale,
          protected: commands.protected,
          replay: commands.ack.data,
        },
        rollout: {
          observed: observed.id,
          disabled: disabled.id,
          oldMode: olderPolicy.progress?.mode,
        },
        executorStarts: f.starts,
        writerStarts: codeCalls(h).length,
      };
    } finally {
      await editor.close();
    }
  } finally {
    try {
      await web?.close();
    } finally {
      try {
        for (const writer of writers) await writer.proveExit();
      } finally {
        await h.close();
      }
    }
  }
}

try {
  const observations = await scenario();
  assert.deepEqual(builds(), build, 'Build/source or harness changed during acceptance');
  result = { passed: true, chromium: browser.version(), ...observations };
} catch (error) {
  result = { passed: false, error: String(error) };
  throw error;
} finally {
  try {
    await browser.close();
  } finally {
    writeFileSync(
      join(output, 'evidence.json'),
      JSON.stringify({ build, captures, result }, null, 2),
    );
    console.log(`P.10 browser evidence: ${output}`);
  }
}
