import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Schema } from 'effect';
import type { Miniflare, Response } from 'miniflare';
import type { BrowserType, Page } from 'playwright';

import {
  EVIDENCE_CACHE_ONLY_HEADER,
  EVIDENCE_CACHE_ONLY_VALUE,
} from '../../../shared/comparison/evidence/packageEvidence.defs.ts';
import { comparisonStatusRuntime } from './comparisonStatus.ts';

const measurementSsrPath = '/typescript/6.0.3...7.0.2';

type MeasurementMode = 'missing' | 'stored' | 'partial' | 'unavailable' | 'read-error';

const SsrCountsSchema = Schema.Struct({
  measurements: Schema.Number,
  publicationTimes: Schema.Number,
  evidence: Schema.Number,
  reads: Schema.Number,
  submissions: Schema.Number,
});

type SsrCounts = typeof SsrCountsSchema.Type;

const decodeCounts = Schema.decodeUnknownSync(SsrCountsSchema);

const assertReadOnlySsrCounts = (counts: SsrCounts, expectedReads: number) => {
  assert.equal(counts.measurements, 2, 'only the two reviewed GETs prefetch measurements');
  assert.equal(counts.publicationTimes, 0, 'publication dates remain client-only');
  assert.equal(counts.evidence, expectedReads, 'stored-hit lookup keeps its existing evidence bound');
  assert.equal(counts.reads, expectedReads, 'each GET observes stored notes without generating them');
  assert.equal(counts.submissions, 0, 'GET never submits a job');
};

const assertMeasurementHtml = async (response: Response, mode: MeasurementMode) => {
  const html = await response.text();
  const overview = html.match(/<section[^>]*aria-labelledby="overview-heading"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  const factSources = html.match(/<section[^>]*id="comparison-fact-sources"[^>]*>([\s\S]*?)<\/section>/)?.[1];

  assert.equal(response.status, 200, mode);
  assert.ok(overview, `${mode}: overview in ordinary HTML`);
  assert.ok(factSources, `${mode}: factual sources in ordinary HTML`);
  assert.equal(
    factSources.includes('2026-10-18T10:00:00.000Z'),
    mode !== 'unavailable',
    `${mode}: measured retrieval time`,
  );
  assert.ok(!html.includes('private-provider-marker'), 'private errors stay private');
  assert.equal(html.includes('Stored fixture interpretation.'), mode === 'stored', 'only stored notes hydrate');

  if (mode === 'partial') assert.ok(!overview.includes('0 matched'), 'unknown advisories are not zero findings');

  assert.equal(
    response.headers.get('cloudflare-cdn-cache-control')?.includes('max-age=43200') ?? false,
    mode === 'stored',
    'measurements alone never enable edge HTML caching',
  );

  return overview;
};

const verifyUnreviewedBounds = async (runtime: Miniflare, origin: string) => {
  for (const path of ['/measurement-fixture/1.0.0...2.0.0', '/typescript/7.0.2...6.0.3']) {
    const response = await runtime.dispatchFetch(`${origin}${path}`);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.ok(!html.includes('2026-10-18T10:00:00.000Z'), 'unreviewed miss does not prefetch measurements');
  }

  const fixture = await runtime.getWorker('measurement-ssr-fixture');

  const counts = decodeCounts(await (await fixture.fetch('https://fixture/counts')).json());

  assertReadOnlySsrCounts(counts, 4);
};

const assertPendingOptionalHtml = async (response: Response) => {
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.ok(html.includes('comparison-node'), 'declaration facts arrive while optional providers are held');
  assert.ok(!html.includes('2026-10-18T10:00:00.000Z'), 'unfinished measurements remain pending');
  assert.ok(!response.headers.get('cloudflare-cdn-cache-control')?.includes('max-age=43200'));
};

const assertPendingOptionalCounts = (counts: SsrCounts) => {
  assert.equal(counts.submissions, 0, 'slow SSR never starts generation');
  assert.equal(counts.reads, 0, 'HTML arrives before the held evidence permits a stored read');
  assert.equal(counts.publicationTimes, 0, 'publication dates do not block SSR');
};

const verifySlowOptionalEvidence = async () => {
  for (const path of [measurementSsrPath, '/measurement-fixture/1.0.0...2.0.0']) {
    const runtime = await comparisonStatusRuntime(0, { measurements: 'slow' });
    const fixture = await runtime.getWorker('measurement-ssr-fixture');
    let watchdog: NodeJS.Timeout | undefined;

    try {
      const origin = (await runtime.ready).origin;
      const stalled = Promise.withResolvers<never>();
      watchdog = setTimeout(() => stalled.reject(new Error(`${path}: optional evidence blocked initial HTML`)), 2_000);
      const response = await Promise.race([runtime.dispatchFetch(`${origin}${path}`), stalled.promise]);
      await assertPendingOptionalHtml(response);
      assertPendingOptionalCounts(decodeCounts(await (await fixture.fetch('https://fixture/counts')).json()));
      console.log(`${path}: declarations render before optional evidence is released`);
    } finally {
      clearTimeout(watchdog);
      await fixture.fetch('https://fixture/release-optional');
      await runtime.dispose();
    }
  }
};

const assertColdSsrCounts = (counts: SsrCounts, path: string) => {
  assert.equal(counts.evidence, 1, 'cold SSR checks the evidence cache');
  assert.equal(counts.measurements, path === measurementSsrPath ? 1 : 0, 'only reviewed SSR checks measurements');
  assert.equal(counts.reads, 0, 'cold evidence inputs never trigger a D1 read');
  assert.equal(counts.submissions, 0, 'cold SSR never starts generation');
  assert.equal(counts.publicationTimes, 0, 'publication dates remain client-only');
};

const verifyColdPublicRequests = async (runtime: Miniflare, origin: string) => {
  const fixture = await runtime.getWorker('measurement-ssr-fixture');
  const base = `${origin}/api/package/typescript/compare`;
  const query = '?from=6.0.3&to=7.0.2';

  for (const endpoint of ['measurements', 'briefing']) {
    const response = await runtime.dispatchFetch(`${base}/${endpoint}${query}`, {
      headers: { [EVIDENCE_CACHE_ONLY_HEADER]: EVIDENCE_CACHE_ONLY_VALUE },
    });

    assert.equal(response.status, 204, `${endpoint}: cold cache-only GET`);
    assert.equal(await response.text(), '', `${endpoint}: cache miss has no payload`);
  }

  const afterMiss = decodeCounts(await (await fixture.fetch('https://fixture/counts')).json());

  assert.equal(afterMiss.reads, 0, 'cache-only briefing miss does not query D1');
  assert.equal(afterMiss.submissions, 0, 'cache-only requests do not generate');

  await verifyOrdinaryPublicRequests(runtime, base, query);
};

const verifyOrdinaryPublicRequests = async (runtime: Miniflare, base: string, query: string) => {
  const fixture = await runtime.getWorker('measurement-ssr-fixture');

  const ordinaryMeasurement = await runtime.dispatchFetch(`${base}/measurements${query}`);

  assert.equal(ordinaryMeasurement.status, 200, 'ordinary measurement request can collect');
  const ordinaryBriefing = await runtime.dispatchFetch(`${base}/briefing${query}`);

  assert.equal(ordinaryBriefing.status, 200, 'ordinary briefing lookup can read stored results');
  assert.equal(decodeCounts(await (await fixture.fetch('https://fixture/counts')).json()).reads, 1);
};

const verifyColdOptionalEvidence = async () => {
  for (const path of [measurementSsrPath, '/measurement-fixture/1.0.0...2.0.0']) {
    const runtime = await comparisonStatusRuntime(0, { measurements: 'cold' });

    try {
      const origin = (await runtime.ready).origin;

      await assertPendingOptionalHtml(await runtime.dispatchFetch(`${origin}${path}`));

      const fixture = await runtime.getWorker('measurement-ssr-fixture');
      const counts = decodeCounts(await (await fixture.fetch('https://fixture/counts')).json());

      assertColdSsrCounts(counts, path);
      await verifyColdPublicRequests(runtime, origin);
    } finally {
      await runtime.dispose();
    }
  }
};

const verifyAvailableMeasurementSsr = async () => {
  for (const measurements of ['missing', 'stored', 'partial', 'unavailable', 'read-error'] as const) {
    const runtime = await comparisonStatusRuntime(0, { measurements });

    try {
      const origin = (await runtime.ready).origin;
      const overviews: string[] = [];

      for (const userAgent of ['Mozilla/5.0', 'Googlebot']) {
        const response = await runtime.dispatchFetch(`${origin}${measurementSsrPath}`, {
          headers: { 'user-agent': userAgent },
        });

        overviews.push(await assertMeasurementHtml(response, measurements));
      }

      assert.equal(overviews[0], overviews[1], `${measurements}: crawler and ordinary substantive facts`);
      const fixture = await runtime.getWorker('measurement-ssr-fixture');
      const counts = decodeCounts(await (await fixture.fetch('https://fixture/counts')).json());

      assertReadOnlySsrCounts(counts, 2);

      if (measurements === 'missing') await verifyUnreviewedBounds(runtime, origin);
      console.log(`${measurements}: initial measurement HTML, crawler parity, bounded reads, no submission`);
    } finally {
      await runtime.dispose();
    }
  }
};

/** Real built frontend and private bindings; the fixture has no queue or job namespace to mutate. */
export const verifyMeasurementSsr = async () => {
  await verifySlowOptionalEvidence();
  await verifyColdOptionalEvidence();
  await verifyAvailableMeasurementSsr();
};

const openMeasurementPage = async (page: Page, origin: string, cold: boolean) => {
  const recovered = cold
    ? page.waitForResponse((response) => response.url().includes('/compare/measurements'))
    : undefined;

  assert.equal((await page.goto(`${origin}${measurementSsrPath}`))?.status(), 200);

  if (recovered !== undefined)
    assert.equal((await recovered).status(), 200, 'browser collects after the SSR cache miss');

  const factSources = page.locator('#comparison-fact-sources');

  await factSources.getByRole('button').click();

  if (cold) await factSources.locator('time[datetime^="2026-10-18"]').first().waitFor();
};

const exerciseMeasurementNavigation = async (page: Page, origin: string, name: string, cold: boolean) => {
  await openMeasurementPage(page, origin, cold);

  const overview = page.locator('section[aria-labelledby="overview-heading"]');
  const factSources = page.locator('#comparison-fact-sources');

  await factSources.locator('time').first().waitFor();
  const initial = [await overview.innerText(), await factSources.innerText()];
  const evidenceDirectory = await mkdtemp(join(tmpdir(), 'issue-12-browser-'));

  await page.screenshot({ path: join(evidenceDirectory, `${name}.png`), fullPage: true });
  await page.locator('nav a[href="/"]').click();
  await page.waitForURL(`${origin}/`);
  await page.goBack();
  await factSources.getByRole('button').click();
  await factSources.locator('time').first().waitFor();
  assert.deepEqual(
    [await overview.innerText(), await factSources.innerText()],
    initial,
    'cached measurement facts and their source times survive client navigation',
  );
  console.log(`${name}: measured overview hydrates and survives home/back navigation; screenshot ${evidenceDirectory}`);
};

export const verifyMeasurementHydration = async (
  engine: BrowserType,
  measurements: 'stored' | 'missing' | 'cold' = 'stored',
) => {
  const runtime = await comparisonStatusRuntime(0, { measurements });
  const browser = await engine.launch({ headless: true });

  try {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    const errors: string[] = [];

    page.on('pageerror', (error) => errors.push(error.message));
    await exerciseMeasurementNavigation(
      page,
      (await runtime.ready).origin,
      `${engine.name()}-${measurements}`,
      measurements === 'cold',
    );
    assert.deepEqual(errors, [], `${engine.name()}: hydration and navigation errors`);
  } finally {
    await browser.close();
    await runtime.dispose();
  }
};

const exerciseProgressiveComparison = async (page: Page, origin: string, release: () => void) => {
  const measured = page.waitForResponse((response) => response.url().includes('/compare/measurements'));
  assert.equal(
    (await page.goto(`${origin}/review-fixture/1.0.0...2.0.0`, { waitUntil: 'domcontentloaded' }))?.status(),
    200,
  );
  await page.locator('#comparison-node').waitFor();
  const overview = page.locator('section[aria-labelledby="overview-heading"]');
  assert.match(await overview.innerText(), /Measuring/);
  const declaration = await page.locator('#comparison-node').innerText();
  release();
  assert.equal((await measured).status(), 200);
  await page.waitForFunction(
    () => !document.querySelector('section[aria-labelledby="overview-heading"]')?.textContent?.includes('Measuring'),
  );
  assert.equal(
    await page.locator('#comparison-node').innerText(),
    declaration,
    'measurement completion retains declarations',
  );
  assert.match(await overview.innerText(), /100%|6[.,]17/, 'late measurements replace only their pending values');
};

export const verifyProgressiveHydration = async (engine: BrowserType) => {
  const runtime = await comparisonStatusRuntime(0, { measurements: 'missing' });
  const gate = Promise.withResolvers<void>();
  const browser = await engine.launch({ headless: true });

  try {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    await page.route('**/compare/measurements**', async (route) => {
      await gate.promise;
      await route.continue();
    });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await exerciseProgressiveComparison(page, (await runtime.ready).origin, gate.resolve);
    assert.deepEqual(errors, [], 'declarations and late measurements hydrate independently');
    console.log(`${engine.name()}: visible declarations remain usable while measurements are held, then update`);
  } finally {
    gate.resolve();
    await browser.close();
    await runtime.dispose();
  }
};
