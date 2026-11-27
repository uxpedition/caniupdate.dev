import assert from 'node:assert/strict';

import { chromium, firefox } from 'playwright';

import { verifyPendingBriefingUi } from './_internals/briefingUiFixture.ts';
import { verifyComparisonHydration } from './_internals/comparisonHydration.ts';
import { verifyComparisonIndexing } from './_internals/comparisonIndexing.ts';
import { verifyComparisonMotion } from './_internals/comparisonMotion.ts';
import { comparisonStatusRuntime } from './_internals/comparisonStatus.ts';
import { verifyComparisonUi } from './_internals/comparisonUi.ts';
import { verifyDependencyLinks, verifyDependencyResolution } from './_internals/dependencyResolution.ts';
import { verifyDiscovery } from './_internals/discovery.ts';
import {
  verifyMeasurementHydration,
  verifyMeasurementSsr,
  verifyProgressiveHydration,
} from './_internals/measurementSsr.ts';

const serve = process.argv.includes('--serve');

const scenarioArg = process.argv.find((arg) => arg.startsWith('--scenario='))?.slice('--scenario='.length);

const scenarios = ['populated', 'loading', 'partial', 'long'] as const;

const scenario = scenarios.find((item) => item === scenarioArg);

if (scenarioArg !== undefined && scenario === undefined) throw new Error(`Unknown scenario: ${scenarioArg}`);

const portArg = process.argv.find((arg) => arg.startsWith('--port='))?.slice('--port='.length);

const port = portArg === undefined ? 5273 : Number(portArg);

if (!Number.isInteger(port) || port < 5000 || port > 5999) throw new Error('Fixture port must be in 5000–5999');

const runtime = await comparisonStatusRuntime(serve ? port : 0, serve && scenario ? { scenario } : {});

try {
  const origin = (await runtime.ready).origin;

  if (serve) {
    console.log(`Comparison status fixtures ready at ${origin}`);
    await new Promise<void>((resolve) => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
  } else {
    await verifyComparisonIndexing();
    await verifyDiscovery();
    await verifyMeasurementSsr();
    await verifyDependencyResolution();

    for (const [path, status] of [
      ['/measurement-fixture/not-a-pair', 400],
      ['/measurement-fixture/1.0.0...', 400],
      ['/measurement-fixture/1.0.0...2.0.0...3.0.0', 400],
      ['/unknown-fixture/1.0.0...2.0.0', 404],
      ['/measurement-fixture/1.0.0...9.9.9', 404],
      ['/unavailable-fixture/1.0.0...2.0.0', 503],
      ['/measurement-fixture/1.0.0...2.0.0', 200],
      ['/api/package/unknown-fixture/compare?from=1.0.0&to=2.0.0', 404],
      ['/api/package/unavailable-fixture/compare?from=1.0.0&to=2.0.0', 503],
      ['/api/package/measurement-fixture/compare/measurements?from=1.0.0&to=2.0.0', 503],
    ] as const) {
      const response = await runtime.dispatchFetch(`${origin}${path}`, { headers: { accept: 'text/html' } });
      const body = await response.text();
      assert.equal(response.status, status, path);
      assert.ok(!body.includes('private-provider-marker'), `${path}: provider details must stay private`);

      if (status !== 200 && response.headers.get('content-type')?.startsWith('text/html')) {
        assert.equal(response.headers.get('cache-control'), 'no-store', path);
        assert.equal(response.headers.get('cloudflare-cdn-cache-control'), 'no-store', path);
      }

      if (status === 200)
        assert.ok(body.includes('comparison-node'), 'useful declaration HTML survives measurement failure');

      if (path.startsWith('/unavailable-fixture'))
        assert.ok(body.includes('unavailable-fixture'), 'retain route identity');
      console.log(`${path} -> ${status}`);
    }

    for (const name of ['measurement-fixture', 'unchanged-fixture']) {
      const response = await runtime.dispatchFetch(`${origin}/${name}/1.0.0...2.0.0`);
      const html = await response.text();
      const overview = html.match(/<section[^>]*aria-labelledby="overview-heading"[^>]*>([\s\S]*?)<\/section>/)?.[1];
      const factSources = html.match(/<section[^>]*id="comparison-fact-sources"[^>]*>([\s\S]*?)<\/section>/)?.[1];
      assert.ok(overview, `${name}: factual overview in initial HTML`);
      assert.ok(factSources, `${name}: exact sources in initial HTML`);

      for (const version of ['1.0.0', '2.0.0']) {
        assert.ok(
          factSources.includes(`href="https://npmx.dev/package/${name}/v/${version}"`),
          `${name}: exact package version on npmx.dev for ${version}`,
        );
      }

      assert.equal(
        overview.includes('&gt;=20'),
        name !== 'unchanged-fixture',
        `${name}: declaration change is not invented or lost`,
      );
      assert.ok(!overview.includes('No size change'), `${name}: missing measurement is not unchanged`);
      assert.ok(!overview.includes('0 matched'), `${name}: missing advisory coverage is not zero matches`);
      assert.ok(!factSources.includes('<time'), `${name}: declarations do not invent a collection time`);
      console.log(`${name}: initial factual overview with exact sources and absent measurements`);
    }

    for (const engine of process.argv.includes('--browsers') ? [chromium, firefox] : []) {
      await verifyComparisonHydration(engine);
      await verifyComparisonMotion(engine);
      await verifyComparisonUi(engine);
      await verifyPendingBriefingUi(engine);
      await verifyMeasurementHydration(engine);
      await verifyProgressiveHydration(engine);
      await verifyDependencyLinks(engine);
      await verifyMeasurementHydration(engine, 'missing');
      await verifyMeasurementHydration(engine, 'cold');
      // Fresh fixture failures for each browser; only public registry calls are replaced.
      const recovery = await comparisonStatusRuntime();
      const browser = await engine.launch({ headless: true });

      try {
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const url = `${(await recovery.ready).origin}/recovery-fixture/1.0.0...2.0.0`;
        const response = await page.goto(url);
        assert.equal(response?.status(), 503, `${engine.name()}: initial SSR failure`);
        await page.locator('#comparison-node').waitFor();
        assert.equal(await page.locator('h1').textContent(), 'recovery-fixture');
        assert.equal(page.url(), url, 'recovery retains comparison identity');
        assert.deepEqual(errors, [], `${engine.name()}: hydration errors`);
        assert.equal((await page.reload())?.status(), 200, 'reload succeeds after registry recovery');
        await page.locator('#comparison-node').waitFor();
        const factSources = page.locator('#comparison-fact-sources');
        await factSources.getByRole('button').click();
        assert.equal(
          await factSources.getByRole('link', { name: 'Package version on npmx.dev', exact: true }).count(),
          2,
          'both package version links remain available after hydration',
        );
        assert.deepEqual(errors, [], `${engine.name()}: overview interaction errors`);
        console.log(`${engine.name()}: SSR 503 -> client declaration recovery -> reload 200`);
      } finally {
        await browser.close();
        await recovery.dispose();
      }
    }
  }
} finally {
  await runtime.dispose();
}
