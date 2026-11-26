import { Effect, Schema } from 'effect';
import { createError, defineEventHandler, getValidatedQuery, getValidatedRouterParams, setResponseHeader } from 'h3';

import { PackagePublicationTimesRequestSchema } from '#shared/comparison/package/publicationTimes.defs';

import { getPackagePublicationTimes } from './compare/_internals/evidenceClient';
import { decodePackageComparisonRouterParams } from './compare/_internals/request';

const decodeQuery = Schema.decodeUnknownSync(
  Schema.Struct({
    from: PackagePublicationTimesRequestSchema.fields.from,
    to: PackagePublicationTimesRequestSchema.fields.to,
  }),
  { errors: 'all', onExcessProperty: 'error' },
);

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store');
  // H3 owns validation and its 400 response before the binding is selected.
  const { packageName } = await getValidatedRouterParams(event, decodePackageComparisonRouterParams);
  const { from, to } = await getValidatedQuery(event, decodeQuery);

  return Effect.runPromise(
    Effect.tryPromise({
      try: () => getPackagePublicationTimes(event.context.cloudflare?.env?.PACKAGE_EVIDENCE, { packageName, from, to }),
      catch: () =>
        createError({ statusCode: 503, statusMessage: 'Publication times temporarily unavailable. Try again later.' }),
    }),
  );
});
