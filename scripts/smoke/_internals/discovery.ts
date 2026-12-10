import assert from 'node:assert/strict';

import type { Miniflare } from 'miniflare';
import type { BrowserType, Page } from 'playwright';

import { comparisonIdentityPath } from '../../../shared/site/comparisonRouteIdentity.ts';
import { REVIEWED_COMPARISONS } from '../../../shared/site/reviewedComparisons.ts';
import { comparisonStatusRuntime } from './comparisonStatus.ts';

const reviewedPaths = REVIEWED_COMPARISONS.map(({ packageName, from, to }) =>
  comparisonIdentityPath(packageName, from, to),
);

const readDiscovery = async (runtime: Miniflare, indexingEnabled: boolean): Promise<string[]> => {
  const origin = (await runtime.ready).origin;
  const sitemap = await runtime.dispatchFetch(`${origin}/sitemap.xml`);
  assert.equal(sitemap.status, 200);
  assert.equal(sitemap.headers.get('content-type'), 'application/xml; charset=utf-8');
  assert.equal(sitemap.headers.get('cache-control'), 'no-store');

  const xml = await sitemap.text();
  const robots = await runtime.dispatchFetch(`${origin}/robots.txt`);
  assert.equal(robots.status, 200);
  assert.equal(robots.headers.get('cache-control'), 'no-store');
  assert.equal((await robots.text()).includes('Sitemap: https://caniupdate.dev/sitemap.xml'), indexingEnabled);
  assert.ok(!xml.includes('<lastmod>'), 'review dates must not become content modification dates');

  const listed = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1] ?? '');
  assert.deepEqual(
    listed,
    indexingEnabled ? ['/', '/about', '/privacy', ...reviewedPaths].map((path) => `https://caniupdate.dev${path}`) : [],
  );

  return listed;
};

const verifyComparisonExplanation = (html: string): void => {
  const explanation = html.match(
    /<section aria-labelledby="what-gets-compared-heading"[^>]*>([\s\S]*?)<\/section>/,
  )?.[1];

  assert.ok(explanation, 'homepage explanation in initial HTML');
  assert.match(explanation, />\s*What gets compared\?\s*<\/h2>/);
  assert.match(explanation, /The comparison covers the package, not your project\./);
  assert.doesNotMatch(explanation, /<details\b/, 'the explanation is not behind a disclosure');
};

const verifyHomepageSections = async (runtime: Miniflare): Promise<void> => {
  const response = await runtime.dispatchFetch(`${(await runtime.ready).origin}/`);
  assert.equal(response.status, 200);
  const html = await response.text();
  verifyComparisonExplanation(html);

  const browse = html.match(/<section aria-labelledby="browse-comparisons-heading"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(browse, 'homepage browse section in initial HTML');
  assert.match(browse, />\s*What can you check before upgrading\?\s*<\/h2>/);
  const links = [...browse.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((match) => match[1] ?? '');
  assert.deepEqual(links, [
    '/typescript/6.0.3...7.0.2',
    '/next/15.5.28...16.4.2',
    '/nuxt/4.6.2...4.7.1',
    '/vite/8.3.4...8.4.2',
  ]);
  assert.ok(
    links.every((path) => reviewedPaths.includes(path)),
    'all homepage comparisons are in the reviewed inventory',
  );
  assert.match(browse, /optional Vite DevTools package: 0\.8\.x and 0\.9\.x\./);
};

const verifyListedPages = async (runtime: Miniflare, urls: string[]): Promise<void> => {
  for (const url of urls) {
    const response = await runtime.dispatchFetch(`${(await runtime.ready).origin}${new URL(url).pathname}`);
    assert.equal(response.status, 200, url);
    assert.equal(response.headers.get('x-robots-tag'), null, url);
    assert.ok((await response.text()).includes(`rel="canonical" href="${url}"`), url);
  }
};

const followBrowseLink = async (page: Page, origin: string, label: string, path: string): Promise<void> => {
  assert.equal((await page.goto(origin))?.status(), 200);
  const browse = page.getByRole('region', { name: 'What can you check before upgrading?' });
  assert.equal(await browse.evaluate((el) => el.scrollWidth <= el.clientWidth), true, 'browse fits a narrow screen');
  assert.equal(await browse.getByRole('listitem').count(), 4, 'one row per featured comparison');
  const link = browse.getByRole('link', { name: label, exact: true });
  await page.locator('.homepage-hero-entrance').waitFor();
  const documentStart = await page.evaluate(() => performance.timeOrigin);
  await link.focus();
  await link.press('Enter');
  await page.waitForURL(`${origin}${path}`);
  assert.equal(await page.evaluate(() => performance.timeOrigin), documentStart, 'link uses client navigation');
  const highlight = page.locator('#reviewed-change');
  await highlight.waitFor();
  assert.equal(await highlight.getByRole('link', { name: /npm manifest for/ }).count(), 2);
};

export const verifyBrowseNavigation = async (engine: BrowserType): Promise<void> => {
  const runtime = await comparisonStatusRuntime();
  const browser = await engine.launch({ headless: true });

  try {
    const { origin } = await runtime.ready;
    const page = await browser.newPage({ viewport: { width: 320, height: 800 }, reducedMotion: 'reduce' });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await followBrowseLink(page, origin, 'Nuxt 4.6.2 vs 4.7.1', '/nuxt/4.6.2...4.7.1');
    await followBrowseLink(page, origin, 'Vite 8.3.4 vs 8.4.2', '/vite/8.3.4...8.4.2');
    assert.deepEqual(errors, [], 'browsing reviewed comparisons has no page errors');
    console.log(`${engine.name()}: browse links and exact release sources work at 320px`);
  } finally {
    await browser.close();
    await runtime.dispose();
  }
};

export const verifyDiscovery = async (): Promise<void> => {
  for (const indexingEnabled of [false, true]) {
    let providerRequests = 0;

    const runtime = await comparisonStatusRuntime(0, {
      indexingEnabled,
      onProviderRequest: () => {
        providerRequests += 1;
      },
    });

    try {
      const listed = await readDiscovery(runtime, indexingEnabled);
      assert.equal(providerRequests, 0, 'sitemap and robots rendering must not collect provider evidence');
      await verifyHomepageSections(runtime);
      await verifyListedPages(runtime, listed);
      console.log(
        `${indexingEnabled ? 'production' : 'nonproduction'} discovery: ${listed.length} sitemap URLs, zero discovery provider requests`,
      );
    } finally {
      await runtime.dispose();
    }
  }
};
