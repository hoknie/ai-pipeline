/** P.8 acceptance, checkout root, Node >=24, existing matching Chromium installation:
 *   PLAYWRIGHT_BROWSERS_PATH="$PWD/node_modules/.cache/ms-playwright" node test/daemon/unit-escalation-browser.ts
 * Requires the current daemon + panel build. --source-daemon explicitly tests src + dist/web.
 * No request interception. One isolated daemon per scenario, both browser widths on that daemon.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import {
  baseModel,
  calls,
  controlWriter,
  exhaustedReason,
  pinReason,
  repairModel,
  routedConfig,
  startGroups,
} from './unit-escalation-browser-fixture.ts';

const root = resolve(import.meta.dirname, '../..');
assert(process.env.PLAYWRIGHT_BROWSERS_PATH, 'Set PLAYWRIGHT_BROWSERS_PATH to existing Chromium');
const args = process.argv.slice(2);
assert(!args.length || (args.length === 1 && args[0] === '--source-daemon'));
const tree = args.length ? 'src' : 'dist';
const entry = (file: string) =>
  join(root, tree, tree === 'src' ? file.replace(/\.js$/, '.ts') : file);
const built = (file: string) => import(pathToFileURL(entry(file)).href);
controlWriter(root, tree);
const [
  { startDaemon },
  { startWebServer },
  { currentBuild, fingerprintTree },
  { executionFixture },
  { progressConfig, worker },
  { failThreeChecks, progressViewports },
  { writers },
  { settle, until },
  { chromium, expect },
] = await Promise.all([
  built('app/index.js'),
  built('presentation/web/index.js'),
  built('platform/build/index.js'),
  import('./managed-checks-execution.ts'),
  import('./managed-checks-helpers.ts'),
  import('./implementation-progress-browser-helpers.ts'),
  import('./implementation-supervisor.ts'),
  import('./harness.ts'),
  import('@playwright/test'),
]);
const output = join(root, 'node_modules/.cache/p8-acceptance', String(Date.now()));
mkdirSync(output, { recursive: true });
const harnessFiles = [
  'test/daemon/unit-escalation-browser.ts',
  'test/daemon/unit-escalation-browser-fixture.ts',
  'test/daemon/implementation-progress-browser-helpers.ts',
  'test/daemon/implementation-supervisor.ts',
  'test/daemon/implementation-continuation-helpers.ts',
  'test/daemon/managed-checks-execution.ts',
  'test/daemon/managed-checks-helpers.ts',
  'test/daemon/harness.ts',
];
const identity = () => ({
  tree,
  source: fingerprintTree(join(root, 'src')).fingerprint,
  webSource: fingerprintTree(join(root, 'web/src')).fingerprint,
  daemon: fingerprintTree(join(root, tree)).fingerprint,
  panel: fingerprintTree(join(root, 'dist/web')).fingerprint,
  harness: Object.fromEntries(
    harnessFiles.map((file) => [
      file,
      createHash('sha256')
        .update(readFileSync(join(root, file)))
        .digest('hex'),
    ]),
  ),
  fakes: fingerprintTree(join(root, 'test/fakes')).fingerprint,
});
const initial = identity();
const daemon = currentBuild();
assert.equal(daemon.fingerprint, initial.daemon);
const browser = await chromium.launch({ headless: true });
const scenarios: unknown[] = [];

async function scenario(name: 'repair' | 'pin-denied' | 'exhausted') {
  const pinned = name === 'pin-denied';
  const exhausted = name === 'exhausted';
  const denied = pinned || exhausted;
  const stopReason = pinned ? pinReason : exhaustedReason;
  const now = Date.now();
  const f = await executionFixture(routedConfig(progressConfig), null, {
    now: () => now,
    telemetry: true,
    environment: { AIP_FAKE_CONTROLLED_TREE: '1' },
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
  const captures: { image: string; url: string; sha256: string }[] = [];
  const snap = async (page: Page, stage: string) => {
    const image = `${name}-${page.viewportSize()!.width}-${stage}.png`;
    const buffer = await page.screenshot({ path: join(output, image) });
    captures.push({
      image,
      url: page.url(),
      sha256: createHash('sha256').update(buffer).digest('hex'),
    });
  };
  const writerStart = writers.length;
  try {
    const { runId, state, chosen, neighbour, attempt, sourceCall, read } = await startGroups(
      f,
      pinned,
      exhausted,
    );
    const before = await read();
    assert.equal(before.decision, undefined);
    assert.equal(before.escalation, undefined);
    const baseline = await calls(h);
    assert.deepEqual(
      baseline.filter((c) => c.step === 'code').map((c) => c.model),
      [baseModel, baseModel],
    );
    assert.equal(baseline.length, 4);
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
    const url = (slug: string) => `${base}#runs/${runId}/${slug}`;
    const row = (p: Page) => p.locator(`[data-run="${runId}"]`);
    const detail = (p: Page, title: string) =>
      p.getByRole('region', { name: `group ${title}`, exact: true });
    const recovery = (p: Page) =>
      p.getByRole('region', { name: 'Implementation recovery', exact: true });
    const select = async (p: Page, title: string) => {
      if (p.viewportSize()!.width === 390)
        await p.getByRole('button', { name: 'Back to the list', exact: true }).click();
      await row(p)
        .getByRole('list', { name: 'run groups', exact: true })
        .getByRole('button', { name: new RegExp(title) })
        .click();
    };
    const baselineUi = async (p: Page, group: typeof chosen) => {
      await expect(p).toHaveURL(url(group.slug));
      const scope = detail(p, group.title);
      const seq = group.attempts.at(-1)!.seq;
      const heading = scope.getByRole('button', { name: new RegExp(`^attempt ${seq} `) });
      await expect(heading.getByText(baseModel, { exact: true })).toBeVisible();
      await expect(heading.locator('[data-provider="alpha"]')).toBeVisible();
      await expect(scope.getByText(repairModel, { exact: true })).toHaveCount(0);
      await expect(scope.getByText(pinReason, { exact: true })).toHaveCount(0);
      await expect(scope.getByRole('heading', { name: 'Executor escalation' })).toHaveCount(0);
      await expect(recovery(p)).toHaveCount(0);
    };
    for (const viewport of progressViewports) {
      const page = await browser.newPage({ viewport });
      pages.push(page);
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript(
        "if (location.protocol === 'http:') localStorage.setItem('aip.web.language', JSON.stringify('en'));",
      );
      await page.goto(`${base}#runs`);
      await expect(row(page)).toBeVisible();
      await snap(page, 'list');
      await row(page).locator(':scope > button').click();
      await baselineUi(page, chosen);
      await snap(page, 'before');
    }
    assert.deepEqual(await calls(h), baseline);
    assert.equal(f.starts, 0);
    client = await worker(h, sourceCall.workerToken);
    await failThreeChecks(f, client, state, chosen, attempt);
    const first = writers.slice(writerStart).find((w) => w.cwd === sourceCall.cwd);
    assert(first, 'missing controlled writer for selected group');
    await until('decision stops selected writer', () => first.stopped);
    const decided = await read();
    assert(decided.decision);
    assert.equal(decided.decision?.class, 'repeated-error');
    assert.deepEqual(decided.decision.refs, ['receipt:0', 'receipt:1', 'receipt:2']);
    first.allowExit();
    await until(
      'CLI accounted before tree proof',
      () => !!chosen.singleUnit?.admissions[0]?.pendingExit,
    );
    assert.deepEqual(await calls(h), baseline);
    await first.proveExit();
    if (denied) {
      await until(
        'human-only escalation refusal',
        () => chosen.status === 'needs_human' && chosen.humanOnly === 'request',
      );
      assert.equal(chosen.singleUnit?.continuation?.stopReason, stopReason);
    } else {
      await until('one real repair launch', async () =>
        (await calls(h)).some((c) => c.step === 'code' && c.model === repairModel),
      );
      await until(
        'observed repair process identity',
        async () => (await read()).escalation?.actualModel === repairModel,
      );
    }
    const result = await read();
    const escalation = result.escalation;
    assert(escalation?.reason);
    assert.equal(escalation.requestedProvider, pinned ? 'alpha' : exhausted ? null : 'beta');
    assert.equal(escalation.actualProvider, denied ? null : 'beta');
    assert.equal(escalation.actualModel, denied ? null : repairModel);
    assert.equal(result.decision?.disposition, denied ? 'human_only' : 'recovery');
    if (denied) {
      assert.equal(escalation.reason, stopReason);
      assert.equal(escalation.requestedModel, null);
      assert.deepEqual(escalation.budgetDelta, { attempts: 0, tokens: 0, timeMs: 0 });
    } else {
      assert.equal(escalation.requestedModel, repairModel);
      assert.deepEqual(escalation.budgetDelta, { attempts: 1, tokens: null, timeMs: null });
      assert.deepEqual(
        (await read(chosen.slug, chosen.attempts.at(-1)!.seq)).escalation,
        escalation,
      );
    }
    const expectedCalls = await calls(h);
    assert.deepEqual(expectedCalls.slice(0, baseline.length), baseline);
    assert.deepEqual(
      expectedCalls.slice(baseline.length),
      denied ? [] : [{ group: chosen.title, step: 'code', model: repairModel }],
    );
    const checkResult = async (p: Page) => {
      await expect(p).toHaveURL(url(chosen.slug));
      const selected = detail(p, chosen.title);
      await expect(selected).toBeVisible();
      if (denied) {
        const reason = recovery(p).getByText(
          exhausted ? 'The unit escalation limit has been reached.' : stopReason,
          { exact: true },
        );
        await expect(reason).toBeVisible();
        await expect(selected.getByRole('heading', { name: 'Executor escalation' })).toHaveCount(0);
        await expect(recovery(p).getByRole('button')).toHaveCount(0);
        await expect(selected.getByRole('button', { name: /^(Continue|Answer)$/ })).toHaveCount(0);
        await expect(selected.getByText(repairModel, { exact: true })).toHaveCount(0);
        const box = await reason.boundingBox();
        assert(box && box.x >= 0 && box.x + box.width <= p.viewportSize()!.width + 1);
      } else {
        const seq = chosen.attempts.at(-1)!.seq;
        const heading = selected.getByRole('button', { name: new RegExp(`^attempt ${seq} `) });
        await expect(heading.getByText(repairModel, { exact: true })).toBeVisible();
        await expect(heading.locator('[data-provider="beta"]')).toBeVisible();
        await expect(recovery(p)).toHaveCount(0);
      }
      assert(await p.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'));
    };
    for (const page of pages) {
      await checkResult(page);
      await snap(page, 'result');
      await page.reload();
      await checkResult(page);
      await snap(page, 'reload');
      await select(page, neighbour.title);
      await baselineUi(page, neighbour);
      await snap(page, 'neighbour');
      await select(page, chosen.title);
      await checkResult(page);
      await snap(page, 'back');
      await page.goto('about:blank');
      await page.goto(url(chosen.slug));
      await checkResult(page);
      await snap(page, 'direct');
    }
    const other = await read(neighbour.slug, neighbour.attempts.at(-1)!.seq);
    assert.equal(other.escalation, undefined);
    assert.equal(other.decision, undefined);
    await assert.rejects(read('not-part-of-this-run'), (error: Error) => {
      assert.match(error.message, /scope not found/i);
      assert(!error.message.includes(repairModel));
      return true;
    });
    for (const page of pages) await checkResult(page);
    await settle(h);
    assert.deepEqual(await calls(h), expectedCalls);
    assert.deepEqual((await read()).escalation, escalation);
    assert.equal(f.starts, 3);
    assert.deepEqual(errors, []);
    scenarios.push({
      name,
      runId,
      chosen: chosen.slug,
      neighbour: neighbour.slug,
      sourceSeq: attempt.seq,
      decisionId: result.decision?.id,
      decisionRefs: result.decision?.refs,
      baselineCalls: baseline,
      before: { attempt: before.attempt, escalation: before.escalation ?? null },
      neighbourAfter: { attempt: other.attempt, escalation: other.escalation ?? null },
      escalation,
      calls: expectedCalls,
      checks: f.starts,
      wrongGroupRead: 'scope not found; no model leak or browser state change',
      captures,
      passed: true,
    });
  } catch (error) {
    for (const page of pages) await snap(page, 'failure').catch(() => undefined);
    scenarios.push({
      name,
      error: String(error),
      calls: await calls(h),
      checks: f.starts,
      captures,
      passed: false,
    });
    throw error;
  } finally {
    try {
      await Promise.all(pages.map((p) => p.close()));
      await client?.close();
      await web?.close();
    } finally {
      try {
        for (const w of writers.slice(writerStart)) await w.proveExit();
      } finally {
        await h.close();
      }
    }
  }
}

let passed = false;
try {
  await scenario('repair');
  await scenario('pin-denied');
  await scenario('exhausted');
  assert.deepEqual(identity(), initial, 'inputs changed during acceptance');
  passed = true;
} finally {
  const evidence = {
    passed,
    node: process.version,
    chromium: browser.version(),
    daemon,
    identity: initial,
    scenarios,
  };
  writeFileSync(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.log(`P.8 browser evidence: ${output}`);
  await browser.close();
}
