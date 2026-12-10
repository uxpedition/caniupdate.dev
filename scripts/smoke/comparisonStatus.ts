import assert from 'node:assert/strict';

import { chromium, firefox } from 'playwright';

import { verifyPendingBriefingUi } from './_internals/briefingUiFixture.ts';
import { verifyComparisonHydration } from './_internals/comparisonHydration.ts';
import { verifyComparisonIndexing } from './_internals/comparisonIndexing.ts';
import { verifyComparisonMotion } from './_internals/comparisonMotion.ts';
import { comparisonStatusRuntime } from './_internals/comparisonStatus.ts';
import { verifyComparisonUi } from './_internals/comparisonUi.ts';
import { verifyDependencyLinks, verifyDependencyResolution } from './_internals/dependencyResolution.ts';
import { verifyDeployedComparisonContract } from './_internals/deployedComparisonContract.ts';
import { verifyBrowseNavigation, verifyDiscovery } from './_internals/discovery.ts';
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
    for (const [pair, heading, overviewHeading] of [
      [
        '1.0.0...2.0.0',
        'measurement-fixture 1 vs 2: What changed from 1.0.0 to 2.0.0?',
        'Before upgrading to measurement-fixture 2',
      ],
      [
        '2.0.0...1.0.0',
        'measurement-fixture 2 vs 1: What changed from 2.0.0 to 1.0.0?',
        'Before downgrading to measurement-fixture 1',
      ],
      ['2.0.0...2.0.0', 'measurement-fixture 2.0.0: Same-version comparison', 'measurement-fixture 2 at a glance'],
      [
        '2.0.0-rc.1...2.0.0',
        'measurement-fixture 2.0.0-rc.1 vs 2.0.0: What changed?',
        'Before upgrading to measurement-fixture 2.0.0',
      ],
      [
        '2.1.0...2.0.0',
        'measurement-fixture 2.1.0 vs 2.0.0: What changed?',
        'Before downgrading to measurement-fixture 2.0.0',
      ],
      [
        '2.0.0+build.1...2.0.0+build.2',
        'measurement-fixture 2.0.0+build.1 vs 2.0.0+build.2: What changed?',
        'At a glance',
      ],
    ] as const) {
      const response = await runtime.dispatchFetch(`${origin}/measurement-fixture/${pair}`);
      assert.equal(response.status, 200, pair);
      const html = await response.text();
      const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/)?.[1];
      const [from, to] = pair.split('...');
      assert.ok(head, `${pair}: SSR head`);
      assert.ok(head.includes(`<title>${heading} · Can I Update?</title>`), `${pair}: SSR title`);
      assert.deepEqual(
        [...head.matchAll(/<meta\b[^>]*name="description"[^>]*content="([^"]+)"[^>]*>/g)].map((match) => match[1]),
        [
          `Compare measurement-fixture ${from} and ${to}: check Node.js requirements, dependencies, bundle size, and security advisories.`,
        ],
        `${pair}: one route-specific SSR description`,
      );
      const h1 = html.match(/<h1\b[^>]*id="package-title"[^>]*>([\s\S]*?)<\/h1>/)?.[1];
      assert.equal(h1?.replace(/<[^>]*>/g, '').trim(), heading, `${pair}: SSR H1`);
      assert.equal(
        h1?.match(/<span\b[^>]*class="text-change"[^>]*>([^<]*)<\/span>/)?.[1],
        from === to ? undefined : to,
        `${pair}: highlight the exact target in the heading, not a second version row`,
      );
      assert.ok(!html.includes('aria-label="Compared versions"'), `${pair}: no duplicate header versions`);
      const firstRow = html.match(/<tbody>\s*<tr[^>]*>([\s\S]*?)<\/tr>/)?.[1];
      assert.match(firstRow ?? '', /Release date/, `${pair}: release date is the first quick comparison row`);
      assert.ok(!firstRow?.includes('<time'), `${pair}: SSR never invents release dates`);
      assert.equal(
        html.match(/<h2\b[^>]*id="overview-heading"[^>]*>([^<]*)<\/h2>/)?.[1]?.trim(),
        overviewHeading,
        `${pair}: SSR overview heading`,
      );
    }

    await verifyDeployedComparisonContract(runtime, origin);

    const reviewed = await runtime.dispatchFetch(`${origin}/typescript/6.0.3...7.0.2`);
    assert.equal(reviewed.status, 200);
    const reviewedHtml = await reviewed.text();

    for (const [section, title, description] of [
      [
        'dependencies',
        'Dependencies',
        'See which packages each version lists as required or optional, and what changed in their version ranges.',
      ],
      [
        'peers',
        'Peer dependencies',
        'See which other packages and version ranges each release expects to work alongside.',
      ],
      [
        'exports',
        'Imports, exports &amp; types',
        'Explore import paths, ES module and CommonJS entry points, and TypeScript declarations.',
      ],
      [
        'install-scripts',
        'Install scripts',
        'See which commands may run during installation and what changed in the script files we could inspect.',
      ],
      [
        'advisories',
        'Security advisories',
        'See which known security advisories match each version and where the results are incomplete.',
      ],
      [
        'fact-sources',
        'Sources &amp; collection times',
        'Open the source records and see when the data was collected, where dates are available.',
      ],
    ] as const) {
      const header = reviewedHtml.match(
        new RegExp(`<section id="comparison-${section}"[^>]*>\\s*<h3>([\\s\\S]*?)</h3>`),
      )?.[1];

      assert.ok(header, `${section}: disclosure heading in initial HTML`);

      const headerText = header
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      assert.equal(headerText, `${title} ${description}`, `${section}: only the title and description in initial HTML`);
    }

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

      if (name === 'measurement-fixture') {
        assert.ok(
          overview.includes(`${name} 2.0.0 requires Node.js 20 or later`),
          'target requirement heads the notice',
        );
        assert.ok(overview.includes(`${name} 1.0.0 declared support for Node.js 18 or later.`), 'previous requirement');
        assert.match(
          overview,
          /<\/h3>\s*<a\b[^>]*href="#comparison-node"[^>]*>[\s\S]*?Node ranges\s*<\/a>/,
          'the target requirement is followed by the link to the exact declaration ranges',
        );
        const nodeRow = html.match(/<tr[^>]*id="comparison-node"[^>]*>([\s\S]*?)<\/tr>/)?.[1];
        assert.ok(nodeRow?.includes('&gt;=18') && nodeRow.includes('&gt;=20'), 'original ranges remain in the table');
      } else {
        assert.ok(!overview.includes('node-requirement-heading'), 'no notice when the declaration is unchanged');
        assert.ok(!overview.includes('href="#comparison-node"'), 'no notice link when the declaration is unchanged');
      }

      assert.ok(!overview.includes('No size change'), `${name}: missing measurement is not unchanged`);
      assert.ok(!overview.includes('0 matched'), `${name}: missing advisory coverage is not zero matches`);
      assert.ok(!factSources.includes('<time'), `${name}: declarations do not invent a collection time`);
      console.log(`${name}: initial factual overview with exact sources and absent measurements`);
    }

    for (const engine of process.argv.includes('--browsers') ? [chromium, firefox] : []) {
      await verifyComparisonHydration(engine);
      await verifyComparisonMotion(engine);
      await verifyBrowseNavigation(engine);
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
        assert.equal(
          await page.getByRole('heading', { level: 1 }).innerText(),
          'recovery-fixture 1 vs 2: What changed from 1.0.0 to 2.0.0?',
        );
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
