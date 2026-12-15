import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { currentBuild, fingerprintTree } from '../../src/platform/build/index.ts';
import { DEFAULT_ASSETS } from '../../src/presentation/web/server.ts';
import type { Harness } from './harness.ts';

/** Persist partial evidence too: a failed acceptance must never look like an unrun scenario. */
export function browserEvidence(h: Harness, page: Page, output: string) {
  mkdirSync(output, { recursive: true });
  const assets = fingerprintTree(DEFAULT_ASSETS);
  const errors: string[] = [];
  const network: { url: string; method?: string; status?: number; error?: string }[] = [];
  const actions: object[] = [];
  const screenshots: string[] = [];
  const routes: object[] = [];
  const flag = () => h.environment.EXPERIMENTAL_IMPROVEMENTS ?? null;
  const state = () => ({ flag: flag(), viewport: page.viewportSize(), url: page.url() });
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('response', (response) => {
    if (response.status() >= 400) network.push({ url: response.url(), status: response.status() });
  });
  page.on('requestfailed', (request) =>
    network.push({
      url: request.url(),
      method: request.method(),
      error: request.failure()?.errorText,
    }),
  );
  const save = (result: string, error?: unknown) => {
    writeFileSync(
      join(output, 'result.json'),
      JSON.stringify(
        {
          result,
          error: error === undefined ? undefined : String(error),
          build: currentBuild(),
          assets: { path: DEFAULT_ASSETS, ...assets },
          finalAssets: fingerprintTree(DEFAULT_ASSETS),
          daemonFlag: flag(),
          temporaryRepository: h.repo,
          routes,
          actions,
          screenshots,
          network,
          errors,
        },
        null,
        2,
      ),
    );
  };
  return {
    assets,
    errors,
    save,
    async step(name: string, action: () => Promise<void>) {
      const before = state();
      try {
        await action();
        actions.push({ name, before, after: state(), result: 'passed' });
      } catch (error) {
        actions.push({ name, before, after: state(), result: 'failed', error: String(error) });
        throw error;
      } finally {
        routes.push(state());
        save('running');
      }
    },
    async screenshot(name: string) {
      const file = `${name}.png`;
      await page.screenshot({ path: join(output, file), fullPage: true });
      screenshots.push(file);
      routes.push(state());
    },
  };
}

export type BrowserEvidence = ReturnType<typeof browserEvidence>;
