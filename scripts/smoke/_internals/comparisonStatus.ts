import { readFile } from 'node:fs/promises';

import { Array as Arr, Boolean as Bool, Match, Option, String as Str } from 'effect';
import { Miniflare, Response } from 'miniflare';
import type { V4FetchHandler } from 'miniflare';

import { reviewManifest, reviewMetadata, reviewNames, reviewSearch } from './comparisonUiFixture.ts';
import { measurementSsrBindings, measurementSsrWorker } from './measurementSsrFixture.ts';
import reviewedManifests from './reviewedManifests.json' with { type: 'json' };

type RuntimeOptions = {
  indexingEnabled?: boolean;
  reviewedEvidence?: 'available' | 'unavailable' | 'thin';
  measurements?:
    | 'cold'
    | 'missing'
    | 'stored'
    | 'partial'
    | 'unavailable'
    | 'read-error'
    | 'slow'
    | 'dates-unavailable'
    | 'dates-malformed';
  scenario?: 'populated' | 'loading' | 'partial' | 'long';
  onProviderRequest?: () => void;
};

const fixtureManifest = (name: string, version: string, thin: boolean) => {
  const manifest = {
    name,
    version,
    engines: { node: name === 'unchanged-fixture' || version === '1.0.0' ? '>=18' : '>=20' },
    dist: { tarball: `https://registry.npmjs.org/${name}/-/fixture.tgz`, shasum: 'abc' },
  };

  const reviewed = reviewedManifests.find((item) => item.name === name && item.version === version);

  return thin || reviewed === undefined ? manifest : reviewed;
};

const reviewRegistryResponse = (url: URL, name: string, version: string) =>
  Match.value(url.pathname).pipe(
    Match.when('/-/v1/search', () => Option.some(Response.json(reviewSearch(url.searchParams.get('text') ?? '')))),
    Match.when(
      () =>
        Bool.and(
          Str.Equivalence(name, 'typescript'),
          Arr.some(['6.0.3', '7.0.2'], (release) => Str.Equivalence(release, version)),
        ),
      () => Option.some(Response.json(reviewManifest(name, version))),
    ),
    Match.when(
      () => Arr.some(reviewNames, (item) => Str.Equivalence(item, name)),
      () =>
        Option.some(
          Response.json(
            Bool.match(Str.isEmpty(version), {
              onTrue: () => reviewMetadata(name),
              onFalse: () => reviewManifest(name, version),
            }),
          ),
        ),
    ),
    Match.orElse(() => Option.none<Response>()),
  );

const registryErrorResponse = (name: string, version: string, unavailableNames: readonly string[]) =>
  Match.value(name).pipe(
    Match.when(
      () => Bool.or(Str.Equivalence(name, 'unknown-fixture'), Str.Equivalence(version, '9.9.9')),
      () => Option.some(new Response('private-provider-marker', { status: 404 })),
    ),
    Match.when(
      () => Arr.some(unavailableNames, (item) => Str.Equivalence(item, name)),
      () => Option.some(new Response('private-provider-marker', { status: 503 })),
    ),
    Match.orElse(() => Option.none<Response>()),
  );

const recoveryFixtureResponse = (name: string, version: string, failedVersions: Set<string>) => {
  if (name !== 'recovery-fixture' || failedVersions.has(version)) return Option.none<Response>();

  failedVersions.add(version);

  return Option.some(new Response('private-provider-marker', { status: 503 }));
};

const partialRegistryResponse = (options: RuntimeOptions, name: string, version: string) => {
  if (options.scenario !== 'partial' || name !== 'typescript' || version !== '6.0.3') return Option.none<Response>();

  return Option.some(Response.json({ ...reviewManifest(name, version), exports: null }));
};

const registryFixture = (options: RuntimeOptions): V4FetchHandler => {
  const failedRecoveryVersions = new Set<string>();
  const unavailableNames = ['unavailable-fixture'];

  if (options.reviewedEvidence === 'unavailable') {
    unavailableNames.push(...reviewedManifests.map(({ name }) => name));
  }

  return async (request) => {
    options.onProviderRequest?.();
    const url = new URL(request.url);

    if (url.origin !== 'https://registry.npmjs.org') throw new Error('Unexpected external provider request');

    const [name = '', version = ''] = url.pathname.slice(1).split('/').map(decodeURIComponent);

    const failure = registryErrorResponse(name, version, unavailableNames);

    if (Option.isSome(failure)) return failure.value;

    const partial = partialRegistryResponse(options, name, version);

    if (Option.isSome(partial)) return partial.value;

    const review = Option.fromUndefinedOr(options.scenario).pipe(
      Option.flatMap(() => reviewRegistryResponse(url, name, version)),
    );

    if (Option.isSome(review)) return review.value;

    const recovery = recoveryFixtureResponse(name, version, failedRecoveryVersions);

    if (Option.isSome(recovery)) return recovery.value;

    return Response.json(fixtureManifest(name, version, options.reviewedEvidence === 'thin'));
  };
};

/** Isolated frontend with fixed registry fixtures and optional private backend fixtures; no external network. */
export const comparisonStatusRuntime = async (port = 0, options: RuntimeOptions = {}) => {
  const script = await readFile('.output/workers/frontend/index.js', 'utf8');
  const mode = options.scenario === 'partial' ? 'review-partial' : (options.scenario ?? options.measurements);

  return new Miniflare({
    host: '127.0.0.1',
    port,
    workers: [
      {
        config: {
          name: 'comparison-status-smoke',
          compatibilityDate: '2026-09-25',
          compatibilityFlags: ['nodejs_compat'],
          manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: script } } },
          assets: { directory: '.output/public', hasUserWorker: true },
          env: {
            PUBLIC_RATE_LIMITER: { type: 'rate-limit', namespace: '1001', simple: { limit: 1000, period: 60 } },
            NUXT_INDEXING_ENABLED: { type: 'text', value: String(options.indexingEnabled ?? false) },
            NUXT_PUBLIC_SITE_URL: { type: 'text', value: 'https://caniupdate.dev' },
            ...measurementSsrBindings(mode),
          },
        },
        dev: { outboundService: { type: 'fetcher', handler: registryFixture(options) } },
      },
      ...measurementSsrWorker(mode),
    ],
  });
};
