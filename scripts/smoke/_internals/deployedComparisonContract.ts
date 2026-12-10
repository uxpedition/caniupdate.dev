import assert from 'node:assert/strict';

import type { Miniflare } from 'miniflare';

import { DEPLOYED_COMPARISON } from '../../smoke-deployed/_internals/comparisonFixture.ts';

/** Catch drift between the deployed smoke's expectations and the built frontend before deployment. */
export const verifyDeployedComparisonContract = async (runtime: Miniflare, origin: string) => {
  const fixture = DEPLOYED_COMPARISON;
  const response = await runtime.dispatchFetch(`${origin}/${fixture.packageName}/${fixture.from}...${fixture.to}`);
  assert.equal(response.status, 200, 'deployed smoke comparison fixture is served');
  const html = await response.text();
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/)?.[1];
  const heading = html.match(/<h1\b[^>]*id="package-title"[^>]*>([\s\S]*?)<\/h1>/)?.[1];
  const overview = html.match(/<h2\b[^>]*id="overview-heading"[^>]*>([^<]*)<\/h2>/)?.[1];

  assert.ok(head?.includes(`<title>${fixture.heading} · Can I Update?</title>`), 'deployed smoke SSR title');
  assert.ok(head?.includes(`name="description" content="${fixture.description}"`), 'deployed smoke SSR description');
  assert.equal(heading?.replace(/<[^>]*>/g, '').trim(), fixture.heading, 'deployed smoke SSR comparison heading');
  assert.equal(overview?.trim(), fixture.overviewHeading, 'deployed smoke SSR overview heading');
};
