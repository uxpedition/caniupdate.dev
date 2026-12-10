import assert from 'node:assert/strict';

import { Schema } from 'effect';
import type { Miniflare } from 'miniflare';
import type { Browser, BrowserType, Locator, Page } from 'playwright';

import { PackageDeclarationsResponseSchema } from '../../../shared/comparison/comparison.defs.ts';
import { comparisonStatusRuntime } from './comparisonStatus.ts';

const verifyPartialAdvisory = async (page: Page) => {
  const row = page.locator('#comparison-advisories');
  await row.getByRole('button').first().click();
  await row.waitFor();
  await row.getByRole('button').first().click();
  const details = page.locator('#details-comparison-advisories');
  await details.waitFor({ state: 'visible' });
  assert.match(await details.innerText(), /partial|incomplete/i, 'partial coverage remains explicit');
  assert.match(await details.innerText(), /unavailable/i, 'missing opposite-side coverage stays unavailable');
  assert.equal(
    await details.getByRole('link', { name: /GHSA-review-0001/ }).count(),
    1,
    'known advisory remains linked',
  );
};

const verifyNodeRanges = async (page: Page, overview: Locator) => {
  const nodeLink = overview.getByRole('link', { name: 'Node ranges', exact: true });
  const requirement = overview.getByRole('heading', { name: /declares a Node\.js requirement$/ });

  const finalLine = await requirement.evaluate(async (heading) => {
    await document.fonts.ready;

    const text = document.createRange();
    text.selectNodeContents(heading);
    const line = Array.from(text.getClientRects()).at(-1);

    return line && { right: line.right, top: line.top, bottom: line.bottom };
  });

  const linkBox = await nodeLink.boundingBox();

  assert.ok(finalLine && linkBox);
  assert.ok(
    linkBox.x >= finalLine.right && linkBox.y < finalLine.bottom && linkBox.y + linkBox.height > finalLine.top,
    'the Node ranges link follows the last line of the requirement on mobile',
  );
  await nodeLink.press('Enter');
  await page.waitForURL(/#comparison-node$/);
  assert.equal(await page.locator('#comparison-node').isVisible(), true);
};

const verifyPartialFacts = async (page: Page) => {
  const overview = page.getByRole('region', { name: 'Before upgrading to typescript 7' });
  await overview.getByText(/To: 1 matched/i).waitFor();
  assert.match(await overview.innerText(), /incomplete coverage/i);
  const exportsRow = page.getByRole('row', { name: /^Exports / });
  assert.match(await exportsRow.innerText(), /Declared \(null\)/);
  assert.doesNotMatch(await exportsRow.locator('td').first().innerText(), /Not declared/);
  const dates = page.getByRole('row', { name: /^Release date/ });
  const fromDate = dates.getByRole('cell').nth(0).locator('time');
  await fromDate.waitFor();
  assert.equal(await fromDate.innerText(), '2 Jan 2020');
  assert.equal(await fromDate.getAttribute('datetime'), '2020-01-02T00:00:00.000Z');
  assert.equal(await dates.getByRole('cell').nth(1).innerText(), 'N/A');
  await verifyNodeRanges(page, overview);
};

const verifyPendingDates = async (page: Page, url: string) => {
  const dates = Promise.withResolvers<void>();

  await page.route('**/typescript/publication-times?*', async (route) => {
    await dates.promise;
    await route.continue();
  });

  try {
    assert.equal((await page.goto(url))?.status(), 200);
    const releaseRow = page.getByRole('row', { name: /^Release date/ });

    await releaseRow.getByRole('status').waitFor({ state: 'attached' });
    assert.deepEqual(await releaseRow.getByRole('cell').allInnerTexts(), ['Loading…', 'Loading…']);
  } finally {
    dates.resolve();
  }
};

const verifyPartialEvidence = async (engine: BrowserType) => {
  const runtime = await comparisonStatusRuntime(0, { scenario: 'partial' });
  const browser = await engine.launch({ headless: true });

  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 900 } });

    await verifyPendingDates(page, `${(await runtime.ready).origin}/typescript/6.0.3...7.0.2`);
    await verifyPartialFacts(page);
    await page.goto(`${(await runtime.ready).origin}/typescript/6.0.3...7.0.2#comparison-dependencies`);
    await page.locator('#comparison-dependencies button[aria-expanded="true"]').waitFor();
    assert.equal(await page.locator('#details-comparison-dependencies').isVisible(), true);
    await page.goto(`${(await runtime.ready).origin}/typescript/6.0.3...7.0.2#comparison-advisories`);
    await page.locator('#comparison-advisories button[aria-expanded="true"]').waitFor();
    assert.equal(await page.locator('#details-comparison-advisories').isVisible(), true);
    await verifyPartialAdvisory(page);
  } finally {
    await browser.close();
    await runtime.dispose();
  }
};

const verifyPendingCitation = async (engine: BrowserType) => {
  const runtime = await comparisonStatusRuntime(0, { scenario: 'loading' });
  const browser = await engine.launch({ headless: true });

  try {
    const page = await browser.newPage();
    await page.goto(`${(await runtime.ready).origin}/typescript/6.0.3...7.0.2#comparison-advisories`);
    await page.locator('#comparison-advisories button[aria-expanded="true"]').waitFor();
    assert.equal(await page.locator('#details-comparison-advisories').isVisible(), true);
    assert.match(await page.locator('#details-comparison-advisories').innerText(), /Checking advisory evidence/i);
  } finally {
    await browser.close();
    await runtime.dispose();
  }
};

const verifyPopulatedAdvisory = async (page: Page) => {
  const advisory = page.getByRole('button', { name: 'Security advisories', exact: true });
  assert.equal(await advisory.getAttribute('aria-expanded'), 'false');
  assert.match(await advisory.innerText(), /which known security advisories match each version/i);
  assert.doesNotMatch(await advisory.innerText(), /\d+ matched/i);
  await advisory.press('Enter');
  const advisoryDetails = page.locator('#details-comparison-advisories');
  await advisoryDetails.getByText('1 matched', { exact: true }).waitFor();
  assert.match(await advisoryDetails.innerText(), /0 matched/i, 'complete To-side zero stays distinct');
};

const verifyDependencyBreakdown = async (page: Page) => {
  const dependencyDisclosure = page.getByRole('button', { name: 'Dependencies', exact: true });
  assert.doesNotMatch(await dependencyDisclosure.innerText(), /declaration changes/i);
  await dependencyDisclosure.click();
  const dependencies = page.locator('#details-comparison-dependencies');
  assert.doesNotMatch(await dependencies.innerText(), /\d+ declaration changes/i, 'no duplicate overall count');
  assert.match(await dependencies.innerText(), /2 dependencies updated/);
  assert.match(await dependencies.innerText(), /1 added/);
  assert.equal(await dependencies.getByRole('rowheader', { name: /review-removed-package/ }).count(), 1);
  assert.equal(await dependencies.getByRole('rowheader', { name: /review-added-package/ }).count(), 1);
  assert.equal(await dependencies.getByRole('rowheader', { name: /review-optional-native-accelerator/ }).count(), 2);
};

const verifyCitationReveal = async (page: Page) => {
  const surface = page.locator('#comparison-exports button[aria-expanded]').first();
  await surface.click();
  assert.equal(await surface.getAttribute('aria-expanded'), 'false');
  const briefing = page.getByLabel('AI briefing');
  await page.locator('details').filter({ has: briefing }).locator('summary').click();
  await briefing.locator('a[href="#comparison-types"]').click();
  assert.equal(new URL(page.url()).hash, '#comparison-types');
  assert.equal(
    await page.locator('#comparison-exports button[aria-expanded]').first().getAttribute('aria-expanded'),
    'true',
  );
  assert.equal(await page.locator('#comparison-types').isVisible(), true, 'citation reveals nested type evidence');
};

const verifyPrefilledForm = async (page: Page, packageName: string, from: string, to: string) => {
  const input = page.getByRole('combobox', { name: 'Package', exact: true });

  await page.waitForFunction(
    ({ expectedFrom, expectedTo }) =>
      document.getElementById('from-version')?.textContent?.trim() === expectedFrom &&
      document.getElementById('to-version')?.textContent?.trim() === expectedTo,
    { expectedFrom: from, expectedTo: to },
  );
  assert.equal(await input.inputValue(), packageName, 'the displayed comparison prefills its editable package');
  assert.equal(await input.getAttribute('aria-expanded'), 'false', 'background prefill never opens package results');
};

const verifyUnsubmittedDraft = async (page: Page) => {
  const draftComparisonRequests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;

    if (path.startsWith('/api/package/review-fixture/compare') || path.endsWith('/review-fixture/publication-times')) {
      draftComparisonRequests.push(path);
    }
  });
  const displayedNode = await page.locator('#comparison-node').innerText();
  await page.getByRole('search').getByRole('combobox').first().fill('review');
  await page.getByRole('option', { name: /review-fixture/ }).click();
  await page.getByRole('combobox', { name: 'From version', exact: true }).click();
  await page.getByRole('option', { name: '2.0.0', exact: true }).click();
  await page.getByRole('combobox', { name: 'To version', exact: true }).click();
  await page.getByRole('option', { name: '2.0.0', exact: true }).click();
  assert.equal(
    await page.getByRole('button', { name: 'Compare versions', exact: true }).isEnabled(),
    true,
    'equal releases remain valid',
  );
  assert.equal(new URL(page.url()).pathname, '/typescript/6.0.3...7.0.2');
  await page.getByRole('heading', { level: 1, name: 'typescript 6 vs 7: What changed from 6.0.3 to 7.0.2?' }).waitFor();
  assert.equal(
    await page.locator('#comparison-node').innerText(),
    displayedNode,
    'draft edits do not replace displayed facts',
  );
  assert.deepEqual(
    draftComparisonRequests,
    [],
    'editing a draft does not collect comparison evidence or generate notes',
  );
};

const verifyCachedPrefill = async (page: Page) => {
  await page.getByRole('button', { name: 'Compare versions', exact: true }).click();
  await page.waitForURL((url) => url.pathname === '/review-fixture/2.0.0...2.0.0');
  await verifyPrefilledForm(page, 'review-fixture', '2.0.0', '2.0.0');
  await page.getByRole('heading', { level: 1, name: 'review-fixture 2.0.0: Same-version comparison' }).waitFor();
  await page.waitForFunction(
    () =>
      document.title === 'review-fixture 2.0.0: Same-version comparison · Can I Update?' &&
      document.querySelectorAll('meta[name="description"]').length === 1 &&
      document
        .querySelector('meta[name="description"]')
        ?.getAttribute('content')
        ?.startsWith('Compare review-fixture 2.0.0 and 2.0.0:'),
  );
  await page.goBack();
  await page.waitForURL((url) => url.pathname === '/typescript/6.0.3...7.0.2');
  await verifyPrefilledForm(page, 'typescript', '6.0.3', '7.0.2');
  await page.waitForFunction(
    () =>
      document.title === 'typescript 6 vs 7: What changed from 6.0.3 to 7.0.2? · Can I Update?' &&
      document.querySelectorAll('meta[name="description"]').length === 1 &&
      document
        .querySelector('meta[name="description"]')
        ?.getAttribute('content')
        ?.startsWith('Compare typescript 6.0.3 and 7.0.2:'),
  );
  await page.goForward();
  await page.waitForURL((url) => url.pathname === '/review-fixture/2.0.0...2.0.0');
  await verifyPrefilledForm(page, 'review-fixture', '2.0.0', '2.0.0');
};

const verifyCompositionInput = async (page: Page) => {
  // Opening the popup flushes controlled input props; composition begins in the next native event turn.
  await page.getByRole('combobox', { name: 'Package', exact: true }).focus();
  await page.waitForFunction(() => document.getElementById('package-search')?.getAttribute('aria-expanded') === 'true');
  await page.evaluate(() => {
    const input = document.getElementById('package-search');

    if (!(input instanceof HTMLInputElement)) throw new Error('Package search input missing');
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    input.value = 'review';
    input.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'review', isComposing: true }));
  });
  assert.equal(await page.locator('#from-version').innerText(), '2.0.0', 'composition does not invalidate mid-edit');
  assert.equal(await page.locator('#to-version').innerText(), '1.0.0');
  await page.evaluate(() => {
    document
      .getElementById('package-search')
      ?.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'review' }));
  });
  await page.waitForFunction(() => document.getElementById('from-version')?.hasAttribute('disabled'));
  assert.equal(await page.getByRole('combobox', { name: 'Package', exact: true }).inputValue(), 'review');
  assert.equal(new URL(page.url()).pathname, '/review-fixture/2.0.0...1.0.0', 'composition edits only the draft');
};

const verifyReversePrefill = async (page: Page, origin: string) => {
  await page.goto(`${origin}/review-fixture/2.0.0...1.0.0`);
  await verifyPrefilledForm(page, 'review-fixture', '2.0.0', '1.0.0');
  const to = page.getByRole('combobox', { name: 'To version', exact: true });

  await to.click();
  assert.equal(
    await page.getByRole('option', { name: '1.0.0', exact: true }).count(),
    0,
    'a reverse controlled release is displayed without becoming a new user choice',
  );
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement === document.getElementById('to-version'));
  assert.equal(await page.getByRole('button', { name: 'Compare versions', exact: true }).isEnabled(), true);
  await verifyCompositionInput(page);
};

const verifySearchRecovery = async (page: Page) => {
  await page.route(
    '**/api/search?*',
    (route) =>
      route.fulfill({
        status: 429,
        contentType: 'application/json',
        body: JSON.stringify({
          statusCode: 429,
          data: { code: 'request-rate-limited', retryAfter: 60 },
        }),
      }),
    { times: 1 },
  );
  const input = page.getByRole('combobox', { name: 'Package', exact: true });
  await input.fill('review');
  const retry = page.getByRole('button', { name: 'Retry package search', exact: true });
  await retry.waitFor();
  assert.equal(await input.getAttribute('aria-invalid'), 'true');
  assert.match((await input.getAttribute('aria-describedby')) ?? '', /package-search-error/);
  await retry.click();
  await page.getByRole('option', { name: /review-fixture/ }).waitFor();
  assert.equal(
    await input.evaluate((element) => element === document.activeElement),
    true,
    'explicit retry restores the search interaction without background reopening',
  );
};

const verifyHomeSubmission = async (page: Page, origin: string) => {
  await page.goto(origin);
  await verifySearchRecovery(page);
  const input = page.getByRole('combobox', { name: 'Package', exact: true });

  const selectedSearch = page.waitForResponse((response) => {
    const url = new URL(response.url());

    return url.pathname === '/api/search' && url.searchParams.get('text') === 'review-fixture';
  });

  await page.getByRole('option', { name: /review-fixture/ }).click();
  await page.getByRole('combobox', { name: 'From version', exact: true }).click();
  await page.getByRole('option', { name: '1.0.0', exact: true }).click();
  await (await selectedSearch).finished();
  await page.evaluate(() => {
    const frame = Promise.withResolvers<void>();
    requestAnimationFrame(() => requestAnimationFrame(() => frame.resolve()));

    return frame.promise;
  });
  assert.equal(await input.getAttribute('aria-expanded'), 'false', 'selection-label search does not reopen its popup');
  await page.getByRole('button', { name: 'Compare versions', exact: true }).click();
  await page.waitForURL((url) => url.pathname === '/review-fixture/1.0.0...2.0.0');
  await verifyPrefilledForm(page, 'review-fixture', '1.0.0', '2.0.0');
};

const recoveryDeclarations = async (page: Page, origin: string) => {
  const url = `${origin}/api/package/recovery-fixture/compare?from=1.0.0&to=2.0.0`;
  const initial = await page.request.get(url);
  const response = initial.status() === 503 ? await page.request.get(url) : initial;
  assert.equal(response.status(), 200);
  const raw: unknown = await response.json();

  return Schema.decodeUnknownSync(PackageDeclarationsResponseSchema)(raw);
};

const holdCanonicalRecovery = async (page: Page, origin: string) => {
  const declarations = await recoveryDeclarations(page, origin);
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    (url) =>
      url.pathname === '/api/package/recovery-fixture/compare' && url.searchParams.get('from') === 'prefill-review',
    async (route) => {
      requested.resolve();
      await release.promise;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(declarations) });
    },
  );

  return { requested: requested.promise, release: () => release.resolve() };
};

const verifyLateCanonicalDraft = async (page: Page, origin: string) => {
  const held = await holdCanonicalRecovery(page, origin);
  assert.equal((await page.goto(`${origin}/recovery-fixture/prefill-review...latest`))?.status(), 503);
  await held.requested;
  await page.getByRole('combobox', { name: 'Package', exact: true }).fill('intentional-canonical-draft');
  held.release();
  await page.waitForURL((url) => url.pathname === '/recovery-fixture/1.0.0...2.0.0');
  await page.locator('#comparison-node').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('#package-search').length === 1);
  assert.equal(
    await page.getByRole('combobox', { name: 'Package', exact: true }).inputValue(),
    'intentional-canonical-draft',
    'late canonical identity preserves the intentionally edited form',
  );
  assert.equal(await page.getByRole('combobox', { name: 'From version', exact: true }).isDisabled(), true);
  assert.match(
    await page.getByRole('heading', { level: 1 }).innerText(),
    /1\.0\.0[\s\S]*2\.0\.0/,
    'displayed facts follow the resolved route rather than the edited draft',
  );
};

const exercisePopulatedPage = async (page: Page, origin: string): Promise<string[]> => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  assert.equal((await page.goto(`${origin}/typescript/6.0.3...7.0.2#comparison-types`))?.status(), 200);
  await page.locator('#comparison-types').waitFor({ state: 'visible' });
  await verifyPopulatedAdvisory(page);
  await verifyDependencyBreakdown(page);
  await verifyPrefilledForm(page, 'typescript', '6.0.3', '7.0.2');
  await verifyCitationReveal(page);
  await verifyUnsubmittedDraft(page);
  assert.deepEqual(errors, [], 'review scenario hydration and nested evidence interactions');

  return errors;
};

const verifyReadOnlyGeneration = async (runtime: Miniflare) => {
  const fixture = await runtime.getWorker('measurement-ssr-fixture');

  const counts = Schema.decodeUnknownSync(Schema.Struct({ submissions: Schema.Natural }))(
    await (await fixture.fetch('https://fixture/counts')).json(),
  );

  assert.equal(counts.submissions, 0, 'stored reads, citations and unsubmitted edits never submit generation');
};

const exerciseComparisonForms = async (browser: Browser, runtime: Miniflare) => {
  const { origin } = await runtime.ready;
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const errors = await exercisePopulatedPage(page, origin);
  await verifyReadOnlyGeneration(runtime);
  const formPage = await browser.newPage({ reducedMotion: 'reduce' });
  formPage.on('pageerror', (error) => errors.push(error.message));
  // Client-only recovery activates the existing submit-and-follow query, unlike the stored-read scenario above.
  await verifyLateCanonicalDraft(formPage, origin);
  await verifyCachedPrefill(page);
  await verifyReversePrefill(page, origin);
  await verifyHomeSubmission(formPage, origin);
  assert.deepEqual(errors, [], 'comparison and native form navigation have no page errors');
};

export const verifyComparisonUi = async (engine: BrowserType) => {
  const runtime = await comparisonStatusRuntime(0, { scenario: 'populated' });
  const browser = await engine.launch({ headless: true });

  try {
    await exerciseComparisonForms(browser, runtime);
  } finally {
    await browser.close();
    await runtime.dispose();
  }

  await verifyPartialEvidence(engine);
  await verifyPendingCitation(engine);
};
