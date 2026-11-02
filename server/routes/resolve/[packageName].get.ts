import { Effect, Schema } from 'effect';
import { identity } from 'effect/Function';
import { createError, defineEventHandler, setResponseHeader, type H3Event } from 'h3';
import { minSatisfying } from 'semver';

import { ParsedPackageMetadataSchema } from '#shared/comparison/package/package.defs';

import { readComparisonRequest } from '../../api/package/[packageName]/compare/_internals/request';

const decodeMetadata = Schema.decodeUnknownEffect(ParsedPackageMetadataSchema);

const readMetadata = Effect.fnUntraced(
  function* (event: H3Event, packageName: string) {
    const response = yield* Effect.tryPromise({
      // Native await ignores an own `then` accessor on the same-realm fetch Promise, unlike direct assimilation.
      try: async () => await event.$fetch(`/api/package/${encodeURIComponent(packageName)}`, { retry: 0 }),
      catch: identity,
    });

    const metadata = yield* decodeMetadata(response);

    if (metadata.name !== packageName) return yield* Effect.fail(new Error('Metadata identity mismatch'));

    return metadata;
  },
  // Native fetch faults and decoder defects were inside the same sanitized metadata boundary.
  Effect.catchCause(() =>
    Effect.fail(
      createError({
        statusCode: 503,
        statusMessage: 'Package metadata temporarily unavailable. Reload this page to try again later.',
      }),
    ),
  ),
);

const resolvePublishedVersions = Effect.fnUntraced(function* (
  event: H3Event,
  packageName: string,
  from: string,
  to: string,
) {
  const metadata = yield* readMetadata(event, packageName);
  // Semver owns range interpretation; both selectors are evaluated before deciding whether either is missing.
  const fromVersion = minSatisfying(metadata.versions, from);
  const toVersion = minSatisfying(metadata.versions, to);

  if (fromVersion === null || toVersion === null) {
    return yield* Effect.fail(
      createError({
        statusCode: 404,
        statusMessage: 'No published release matches one or both dependency ranges. Choose different ranges.',
      }),
    );
  }

  return new Response(null, {
    status: 302,
    headers: {
      Location: `/${encodeURIComponent(packageName)}/${fromVersion}...${toVersion}`,
      'Cache-Control': 'no-store',
      'Cloudflare-CDN-Cache-Control': 'no-store',
    },
  });
});

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store');
  setResponseHeader(event, 'Cloudflare-CDN-Cache-Control', 'no-store');
  // H3 owns parameter/query validation and its original rejection before metadata work starts.
  const { packageName, from, to } = await readComparisonRequest(event);

  return Effect.runPromise(resolvePublishedVersions(event, packageName, from, to));
});
