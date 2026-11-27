import assert from 'node:assert/strict';

import type { BrowserType, Page } from 'playwright';

import { comparisonStatusRuntime } from './comparisonStatus.ts';

const stylesheet = /\/_nuxt\/pages\.[^/?]+\.css(?:\?.*)?$/;

const exerciseSearchHydration = async (page: Page, origin: string, releaseStylesheet: () => void) => {
  const stylesheetRequest = page.waitForRequest((request) => stylesheet.test(request.url()), { timeout: 15_000 });

  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await stylesheetRequest;

  const input = page.getByRole('combobox', { name: 'Package', exact: true });

  assert.equal(await input.isDisabled(), true, 'search cannot be edited before hydration');
  releaseStylesheet();
  await page.waitForFunction(() => {
    const input = document.querySelector('#package-search');

    return input instanceof HTMLInputElement && !input.disabled;
  });

  const response = page.waitForResponse((candidate) => {
    const url = new URL(candidate.url());

    return url.pathname === '/api/search' && url.searchParams.get('text') === 'review-fixture';
  });

  await input.fill('review-fixture');
  assert.equal((await response).status(), 200, 'hydrated search responds');
  await page
    .getByRole('option', { name: /review-fixture/ })
    .first()
    .waitFor();
  assert.equal(await input.inputValue(), 'review-fixture', 'search text is retained');
};

/** A delayed page stylesheet keeps the server-rendered form visible before Vue mounts it. */
export const verifyComparisonHydration = async (engine: BrowserType) => {
  const runtime = await comparisonStatusRuntime(0, { scenario: 'populated' });
  const browser = await engine.launch({ headless: true });
  const page = await browser.newPage();
  const releaseStylesheet = Promise.withResolvers<void>();
  const errors: string[] = [];

  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(stylesheet, async (route) => {
    await releaseStylesheet.promise;
    await route.continue();
  });

  try {
    await exerciseSearchHydration(page, (await runtime.ready).origin, releaseStylesheet.resolve);
    assert.deepEqual(errors, [], `${engine.name()}: hydration and search have no page errors`);
    console.log(`${engine.name()}: search waits for hydration and retains input`);
  } finally {
    releaseStylesheet.resolve();
    await browser.close();
    await runtime.dispose();
  }
};
