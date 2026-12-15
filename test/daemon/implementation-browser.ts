/** Run from the checkout root, only after the shared code is ready (Node >= 24):
 *   npm run build
 *   npm run test:browser:install
 *   node test/daemon/implementation-browser.ts
 * Bounded diagnosis of both stale/review widths: append --stale-only.
 * This is the final-build harness, NOT npm run test:browser (the mock web server).
 * Both widths cover list clicks/back/ordinary neighbour, reload and direct links;
 * manual-stale holds tab updates at N while another client advances to N+1 ready,
 * rejects the stale click without mutation, then refreshes and proceeds to review.
 * Screenshots and redacted evidence: node_modules/.cache/p4-acceptance/<timestamp>/
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';

const root = resolve(import.meta.dirname, '../..');
const helper = pathToFileURL(join(root, 'test/daemon/implementation-supervisor.ts')).href;
// The only substituted boundary is the supervisor. All application, IPC, web routes
// and frontend assets below come from dist/. The real fake CLI still runs in git/XDG.
registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (url.endsWith('/dist/feature/agents/services/supervisor.js')) {
      const source =
        typeof loaded.source === 'string'
          ? loaded.source
          : Buffer.from(loaded.source as Uint8Array).toString('utf8');
      assert(source.includes('export function launchProcess('), 'unexpected supervisor build');
      return {
        ...loaded,
        source:
          source.replace('export function launchProcess(', 'function nativeLaunchProcess(') +
          `\nimport { controlledLaunch } from ${JSON.stringify(helper)};\n` +
          'export function launchProcess(...args) { return controlledLaunch(nativeLaunchProcess, ...args); }\n',
      };
    }
    return loaded;
  },
});

const built = (file: string) => import(pathToFileURL(join(root, 'dist', file)).href);
const [
  { startDaemon },
  { startWebServer },
  { currentBuild, fingerprintTree },
  fixtures,
  supervisor,
  polling,
] = await Promise.all([
  built('app/index.js'),
  built('presentation/web/index.js'),
  built('platform/build/index.js'),
  import('./implementation-continuation-helpers.ts'),
  import('./implementation-supervisor.ts'),
  import('./harness.ts'),
]);
const { continuationFixture, codeCalls, expire, writerFor } = fixtures;
const { until, settle, startRun } = polling;
const output = join(root, 'node_modules/.cache/p4-acceptance', String(Date.now()));
mkdirSync(output, { recursive: true });
process.env.PLAYWRIGHT_BROWSERS_PATH = join(root, 'node_modules/.cache/ms-playwright');
const { chromium, expect } = await import('@playwright/test');
const browser = await chromium.launch({ headless: true });
const evidence: unknown[] = [];

async function capture(page: Page, name: string) {
  await page.screenshot({ path: join(output, `${name}.png`), fullPage: true });
}

async function backToList(page: Page, narrow: boolean) {
  if (narrow) await page.getByRole('button', { name: 'Back to the list', exact: true }).click();
  // Wide layout keeps the list beside the detail; row selection replaces the
  // address rather than pushing browser history. Returning uses that visible list.
  else await expect(page.locator('[data-run]').first()).toBeVisible();
}

async function openListRow(page: Page, runId: string) {
  await page.locator(`[data-run="${runId}"] > button`).click();
  await expect(page).toHaveURL(new RegExp(`#runs/${runId}(?:/|$)`));
}

async function conflictScenario(narrow: boolean) {
  if (process.argv.includes('--stale-only')) return;
  const name = `conflict-${narrow ? 'narrow' : 'wide'}`;
  const f = await continuationFixture(
    {},
    {},
    {
      startDaemon,
      entry: [process.execPath, join(root, 'dist/cli/main.js')],
      temporaryDirectory: join(root, 'node_modules/.cache/p4-runtime'),
    },
  );
  let web: Awaited<ReturnType<typeof startWebServer>> | undefined;
  let page: Page | undefined;
  try {
    f.h.script({
      plan: [{}],
      code: [
        {
          sessionIds: ['session-1', 'foreign-session'],
          usage: [{ input: 100, output: 20 }],
          waitFor: f.h.gate('never'),
          noReport: true,
        },
      ],
    });
    const { runId, group } = await f.start();
    await until(
      'definitive session conflict',
      () => group.singleUnit!.continuation?.stopReason === 'session_mismatch',
    );
    assert.equal(group.singleUnit!.admissions[0]!.exited, false);
    web = await startWebServer({
      socket: f.h.socket,
      host: '127.0.0.1',
      port: 0,
      auth: 'none',
      repository: f.h.repo,
      stateDirectory: f.h.state,
      assets: join(root, 'dist/web'),
    });
    page = await browser.newPage({
      viewport: narrow ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    });
    await page.addInitScript(() => localStorage.setItem('aip.web.language', JSON.stringify('en')));
    await page.goto(`${web.url.split('#')[0]}#runs`);
    await openListRow(page, runId);
    const actualUrl = page.url();
    await page.reload();
    assert.equal(page.url(), actualUrl);
    const recovery = page.getByRole('region', { name: 'Implementation recovery' });
    await expect(recovery).toContainText('Implementation recovery stopped');
    await expect(recovery.getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('textbox')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Answer', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Continue', exact: true })).toHaveCount(0);
    await capture(page, `${name}-stopped-before-tree-proof`);
    await settle(f.h);
    assert.equal(codeCalls(f.h).length, 1);
    evidence.push({
      name,
      url: actualUrl,
      outcome: 'passed',
      treeExited: false,
      answerOff: true,
      continueOff: true,
      spawnCount: 1,
    });
  } finally {
    await page?.close();
    await web?.close();
    for (const writer of supervisor.writers.filter((item) =>
      codeCalls(f.h).some((call) => call.cwd === item.cwd),
    ))
      await writer.proveExit();
    await f.close();
  }
}

async function scenario(
  automatic: boolean,
  enabled: boolean,
  budget: boolean,
  narrow: boolean,
  stale = false,
) {
  if (process.argv.includes('--stale-only') && !stale) return;
  const name = `${enabled ? (automatic ? 'auto' : 'manual') : 'off'}-${stale ? 'stale-review' : budget ? 'budget' : 'count'}-${narrow ? 'narrow' : 'wide'}`;
  const f = await continuationFixture(
    {
      automatic,
      attemptTimeoutMs: 60000,
      maxContinuations: budget || stale ? 3 : 1,
      ...(stale ? { stepAgentMs: 60000 } : {}),
    },
    {},
    {
      startDaemon,
      entry: [process.execPath, join(root, 'dist/cli/main.js')],
      temporaryDirectory: join(root, 'node_modules/.cache/p4-runtime'),
    },
  );
  let web: Awaited<ReturnType<typeof startWebServer>> | undefined;
  let page: Page | undefined;
  let holdTabUpdates = false;
  try {
    web = await startWebServer({
      socket: f.h.socket,
      host: '127.0.0.1',
      port: 0,
      auth: 'none',
      repository: f.h.repo,
      stateDirectory: f.h.state,
      assets: join(root, 'dist/web'),
    });
    // Stale-tab acceptance includes several screenshots and a real worker report;
    // its fixture needs an execution window distinct from the 5s budget-stop demo.
    const { runId, group, attempt } = await f.start(enabled, stale ? 60000 : undefined);
    // A real ordinary run with no singleUnit or continuation policy. Its held
    // planner never starts a code writer, so browsing must not change spawn count.
    // Only this temporary fixture's queue admits both independent demo runs.
    await f.h.call('queue_settings', { repository: f.h.repo, parallel: 2 });
    f.h.script({ plan: [{ waitFor: f.h.gate('ordinary-plan'), noReport: true }] });
    const neighbour = await startRun(f.h, {
      repository: f.h.repo,
      pipeline: 'feature',
      task: 'Ordinary neighbouring group without recovery',
    });
    await until(
      'ordinary neighbour CLI loaded its held script',
      () => fixtures.agentCalls(f.h).filter((call) => call.step === 'plan').length === 2,
    );
    const neighbourGroup = f.h.running.application.services.runs.states.get(neighbour.runId)
      .groups[0]!.slug;
    if (stale) fixtures.prepareBrowserReview(f.h);
    else fixtures.restoreContinuationScript(f.h);
    page = await browser.newPage({
      viewport: narrow ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    });
    if (stale)
      await page.routeWebSocket('**/*', (socket) => {
        const server = socket.connectToServer();
        server.onMessage((message) => {
          if (!holdTabUpdates) socket.send(message);
        });
        socket.onMessage((message) => server.send(message));
      });
    await page.addInitScript(() => localStorage.setItem('aip.web.language', JSON.stringify('en')));
    const route = `#runs/${runId}/${group.slug}`;
    const url = `${web.url.split('#')[0]}${route}`;
    await page.goto(`${web.url.split('#')[0]}#runs`);
    await expect(page.locator(`[data-run="${runId}"]`)).toBeVisible();
    await capture(page, `${name}-list`);
    await openListRow(page, runId);
    const recovery = page.getByRole('region', { name: 'Implementation recovery' });
    await expect(page.locator('body')).toContainText('Recover interrupted parser implementation');
    await expect(recovery).toHaveCount(0);
    await capture(page, `${name}-before`);
    f.advance(1000);
    await expire(f.h, runId, attempt.seq);
    await until('held physical exit', () => writerFor(f.h, 0).stopped);
    if (enabled) {
      await expect(recovery).toContainText('waiting for exit');
      await expect(recovery.getByRole('button', { name: 'Continue', exact: true })).toHaveCount(0);
    } else await expect(recovery).toHaveCount(0);
    await capture(page, `${name}-waiting`);
    assert.equal(codeCalls(f.h).length, 1);
    await backToList(page, narrow);
    await openListRow(page, neighbour.runId);
    await expect(page.locator('body')).toContainText(
      'Ordinary neighbouring group without recovery',
    );
    await expect(recovery).toHaveCount(0);
    await settle(f.h);
    assert.equal(codeCalls(f.h).length, 1, 'ordinary list selection must not spawn a writer');
    await capture(page, `${name}-ordinary-list-click`);
    await backToList(page, narrow);
    await openListRow(page, runId);
    if (enabled) await expect(recovery).toContainText('waiting for exit');
    writerFor(f.h, 0).allowExit();
    await until('CLI exit without containment proof', () => writerFor(f.h, 0).cliExited);
    await settle(f.h);
    assert.equal(codeCalls(f.h).length, 1);
    // Reload the actual address selected by the list, without repairing its route.
    assert.equal(new URL(page.url()).hash, route);
    await page.reload();
    await expect(page.locator('body')).toContainText('Recover interrupted parser implementation');
    if (enabled) await expect(recovery).toContainText('waiting for exit');
    await capture(page, `${name}-cli-exit-reload`);
    assert.equal(codeCalls(f.h).length, 1);
    await writerFor(f.h, 0).proveExit();
    let failedRequests = 0;
    let continuationRequests = 0;
    if (enabled && !automatic) {
      await expect(recovery).toContainText('ready to continue');
      await capture(page, `${name}-ready`);
      const endpoint = `**/api/runs/${runId}/groups/${group.slug}/retry`;
      await page.route(endpoint, async (request) => {
        assert.equal(request.request().postDataJSON().continueImplementation, true);
        failedRequests += 1;
        await request.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Controlled acceptance command failure' }),
        });
      });
      await recovery.getByRole('button', { name: 'Continue', exact: true }).click();
      await expect(page.locator('body')).toContainText('Controlled acceptance command failure');
      await settle(f.h);
      assert.equal(failedRequests, 1, 'failed command must not be retried automatically');
      assert.equal(codeCalls(f.h).length, 1);
      await capture(page, `${name}-command-error`);
      await page.unroute(endpoint);
      let shownSeq = attempt.seq;
      let staleWallet: string | undefined;
      if (stale) {
        // Model a tab whose live updates are delayed, not a fabricated API reply.
        // Keep showing N while another client continues it and N+1 becomes ready.
        holdTabUpdates = true;
        await f.h.call('retry', {
          runId,
          group: group.slug,
          continueImplementation: true,
          attemptSeq: attempt.seq,
        });
        await until('other client replacement', () => codeCalls(f.h).length === 2);
        shownSeq = group.attempts.at(-1)!.seq;
        f.advance(1000);
        await expire(f.h, runId, shownSeq);
        await writerFor(f.h, 1).proveExit();
        await until(
          'newer attempt ready behind stale tab',
          () => group.singleUnit!.continuation?.reason === 'ready_to_continue',
        );
        assert.equal(group.singleUnit!.continuation!.continuations, 1);
        staleWallet = JSON.stringify(group.singleUnit);
        await expect(recovery.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
      }
      await page.route(endpoint, async (request) => {
        assert.equal(request.request().postDataJSON().continueImplementation, true);
        assert.equal(
          request.request().postDataJSON().attemptSeq,
          stale && continuationRequests > 0 ? shownSeq : attempt.seq,
        );
        continuationRequests += 1;
        await request.continue();
      });
      const response = page.waitForResponse(
        (response) =>
          response.url().endsWith(`/api/runs/${runId}/groups/${group.slug}/retry`) &&
          response.request().method() === 'POST',
      );
      await recovery.getByRole('button', { name: 'Continue', exact: true }).click();
      const result = await response;
      // Existing IPC rejection mapping is HTTP 400; do not invent a new text-based
      // status mapping merely for this command. The exact stale rejection matters.
      assert.equal(result.status(), stale ? 400 : 200);
      if (stale) {
        const failure = await result.json();
        await expect(page.locator('body')).toContainText(failure.error);
        await settle(f.h);
        assert.equal(codeCalls(f.h).length, 2, 'stale click must not spawn a third writer');
        assert.equal(group.attempts.at(-1)!.seq, shownSeq);
        assert.equal(group.singleUnit!.continuation!.continuations, 1);
        assert.equal(group.singleUnit!.continuation!.reason, 'ready_to_continue');
        assert.equal(
          JSON.stringify(group.singleUnit),
          staleWallet,
          'stale command must not mutate the unit wallet',
        );
        await capture(page, `${name}-stale-command`);
        holdTabUpdates = false;
        await page.reload();
        await expect(recovery).toContainText('ready to continue');
        await capture(page, `${name}-stale-refreshed`);
        const refreshed = page.waitForResponse(
          (response) =>
            response.url().endsWith(`/api/runs/${runId}/groups/${group.slug}/retry`) &&
            response.request().method() === 'POST',
        );
        await recovery.getByRole('button', { name: 'Continue', exact: true }).click();
        assert.equal((await refreshed).status(), 200);
      }
    }
    if (enabled) {
      const resumedIndex = stale ? 2 : 1;
      await until('resumed fake writer', () => codeCalls(f.h).length === resumedIndex + 1);
      if (!automatic) assert.equal(continuationRequests, stale ? 2 : 1);
      assert.equal(codeCalls(f.h)[resumedIndex]!.resume, 'session-1');
      assert.notEqual(codeCalls(f.h)[resumedIndex]!.workerToken, codeCalls(f.h)[0]!.workerToken);
      assert.equal(codeCalls(f.h)[resumedIndex]!.cwd, codeCalls(f.h)[0]!.cwd);
      for (const [path, bytes] of Object.entries(fixtures.retained))
        assert.equal(readFileSync(join(codeCalls(f.h)[resumedIndex]!.cwd, path), 'utf8'), bytes);
      if (stale) assert.equal(group.singleUnit!.continuation!.continuations, 2);
      await expect(recovery).toHaveCount(0);
      await capture(page, `${name}-resumed`);
      if (stale) {
        await fixtures.reportBrowserImplementation(f.h, runId, join(root, 'dist/cli/main.js'));
        f.h.open('browser-implementation');
        await until(
          'replacement implementation reported',
          () =>
            !!f.h.running.application.services.runs.states.get(runId).groups[0]!.attempts.at(-1)!
              .report,
        );
        f.h.open('browser-implementation-exit');
        await until(
          'replacement CLI exited naturally',
          () => writerFor(f.h, resumedIndex).cliExited,
        );
        await writerFor(f.h, resumedIndex).proveExit();
        await until(
          'subsequent review running',
          () =>
            f.h.running.application.services.runs.states.get(runId).groups[0]!.attempts.at(-1)!
              .stepId === 'review',
        );
        await expect(recovery).toHaveCount(0);
        await capture(page, `${name}-subsequent-review`);
        const reviewAttempt = group.attempts.at(-1)!;
        await expire(f.h, runId, reviewAttempt.seq);
        await until('review interrupted normally', () => reviewAttempt.status === 'failed');
        await expect(recovery).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Retry step', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Continue', exact: true })).toHaveCount(0);
        assert.equal(codeCalls(f.h).length, 3);
        await capture(page, `${name}-review-ordinary-retry`);
        const endpoint = `**/api/runs/${runId}/groups/${group.slug}/retry`;
        await page.unroute(endpoint);
        await page.route(endpoint, async (request) => {
          assert.equal(request.request().postDataJSON().continueImplementation, undefined);
          assert.equal(request.request().postDataJSON().attemptSeq, undefined);
          await request.continue();
        });
        await page.getByRole('button', { name: 'Retry step', exact: true }).click();
        await until('ordinary review retry running', () => {
          const current = group.attempts.at(-1)!;
          return (
            current.seq !== reviewAttempt.seq &&
            current.stepId === 'review' &&
            current.status === 'running'
          );
        });
        await expect(recovery).toHaveCount(0);
        assert.equal(codeCalls(f.h).length, 3);
        await capture(page, `${name}-review-retried`);
      } else {
        f.advance(budget ? 3501 : 1000);
        const state = f.h.running.application.services.runs.states.get(runId);
        await expire(f.h, runId, state.groups[0]!.attempts.at(-1)!.seq);
        await writerFor(f.h, 1).proveExit();
        await until(
          'sticky budget stop',
          () => !!state.groups[0]!.singleUnit!.continuation?.stopReason,
        );
        await expect(recovery).toContainText('Implementation recovery stopped');
        await expect(recovery).toContainText(budget ? 'agent-time budget' : 'maximum number');
        await expect(recovery.getByRole('button')).toHaveCount(0);
        await capture(page, `${name}-stopped`);
        assert.equal(codeCalls(f.h).length, 2);
      }
    }
    const beforeReload = codeCalls(f.h).length;
    await backToList(page, narrow);
    await openListRow(page, neighbour.runId);
    await expect(page.locator('body')).toContainText(
      'Ordinary neighbouring group without recovery',
    );
    await expect(recovery).toHaveCount(0);
    await settle(f.h);
    assert.equal(
      codeCalls(f.h).length,
      beforeReload,
      'switching away from recovery must not spawn',
    );
    await capture(page, `${name}-ordinary-after-recovery-click`);
    await backToList(page, narrow);
    await openListRow(page, runId);
    // Reload and fresh direct-link loading are separate from the click-only path.
    assert.equal(new URL(page.url()).hash, route);
    await page.reload();
    if (stale || !enabled) await expect(recovery).toHaveCount(0);
    else await expect(recovery).toContainText('Implementation recovery stopped');
    await capture(page, `${name}-reload`);
    await page.goto('about:blank');
    await page.goto(url);
    await expect(page.locator('body')).toContainText('Recover interrupted parser implementation');
    if (stale || !enabled) await expect(recovery).toHaveCount(0);
    else await expect(recovery).toContainText('Implementation recovery stopped');
    await capture(page, `${name}-direct-link`);
    await page.goto(`${web.url.split('#')[0]}#runs/${neighbour.runId}/${neighbourGroup}`);
    await expect(page.locator('body')).toContainText(
      'Ordinary neighbouring group without recovery',
    );
    await expect(recovery).toHaveCount(0);
    await capture(page, `${name}-ordinary-after-recovery`);
    await settle(f.h);
    assert.equal(codeCalls(f.h).length, beforeReload);
    evidence.push({
      name,
      route,
      url,
      automatic,
      enabled,
      failedRequests,
      continuationRequests,
      staleRejected: stale,
      navigation: [
        'list-row',
        'back',
        'ordinary-row',
        'return-row',
        'reload',
        'direct-link',
        'ordinary-after-recovery',
      ],
      spawnCount: beforeReload,
      ...(enabled ? { retainedWork: fixtures.retained } : {}),
      group: await f.h.group(runId, group.slug),
      calls: codeCalls(f.h).map(({ step, sessionId, resume }) => ({ step, sessionId, resume })),
    });
  } catch (error) {
    if (page) await capture(page, `${name}-failure`).catch(() => undefined);
    evidence.push({
      name,
      outcome: 'failed',
      error: String(error),
      spawnCount: codeCalls(f.h).length,
      runtimeDirectory: f.h.fakeState,
      workerDiagnostics: fixtures.browserWorkerDiagnostics(f.h),
      calls: codeCalls(f.h).map(({ step, resume, sessionId }) => ({ step, resume, sessionId })),
    });
    throw error;
  } finally {
    await page?.close();
    await web?.close();
    // The helper and the built supervisor share this test-only registry.
    for (const writer of supervisor.writers.filter((item) =>
      codeCalls(f.h).some((call) => call.cwd === item.cwd),
    ))
      await writer.proveExit();
    await f.close();
  }
}

try {
  for (const narrow of [false, true]) {
    await conflictScenario(narrow);
    await scenario(true, true, false, narrow);
    await scenario(false, true, false, narrow);
    await scenario(true, true, true, narrow);
    await scenario(false, false, false, narrow);
    await scenario(false, true, false, narrow, true);
  }
} finally {
  await browser.close();
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  writeFileSync(
    join(output, 'evidence.json'),
    JSON.stringify(
      {
        sha: git('rev-parse', 'HEAD'),
        trackedDiffSha256: createHash('sha256')
          .update(git('diff', '--binary', 'HEAD'))
          .digest('hex'),
        daemonBuild: currentBuild(),
        panelBuild: fingerprintTree(join(root, 'dist/web')),
        sourceBuild: fingerprintTree(join(root, 'src')),
        testHarness: fingerprintTree(join(root, 'test/daemon')),
        instrumentation:
          'Dist supervisor launchProcess uses the controlled test-tree proof gate; stale-tab scenarios temporarily delay real WebSocket messages. HTTP commands and daemon responses are real except the explicit command-error case.',
        scenarios: evidence,
      },
      null,
      2,
    ),
  );
  console.log(`P4 browser evidence: ${output}`);
}
