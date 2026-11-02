import { Effect } from 'effect';
import { createError, defineEventHandler, getValidatedRouterParams, setResponseHeader } from 'h3';

import { getPackageMetadata } from './compare/_internals/evidenceClient';
import { decodePackageComparisonRouterParams } from './compare/_internals/request';

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store');
  // H3 validation stays native: its scheduling and raw rejection precede the evidence boundary.
  const { packageName } = await getValidatedRouterParams(event, decodePackageComparisonRouterParams);

  return Effect.runPromise(
    Effect.tryPromise({
      try: () => getPackageMetadata(event.context.cloudflare?.env?.PACKAGE_EVIDENCE, packageName),
      catch: () =>
        createError({
          statusCode: 503,
          statusMessage: 'Package metadata temporarily unavailable. Try again later.',
        }),
    }),
  );
});
