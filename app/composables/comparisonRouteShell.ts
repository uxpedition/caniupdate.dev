import { Boolean, flow, Schema } from 'effect';

import { isComparisonRouteParams } from '~/composables/comparisonRouteParams';

export const validateComparisonRouteParams = flow(
  isComparisonRouteParams,
  Boolean.match({
    onTrue: () => true as const,
    onFalse: () => ({ statusCode: 400, statusMessage: 'Invalid comparison route' }),
  }),
);

export const isComparisonPage = Schema.is(Schema.Literal('packageName-versionPair'));
