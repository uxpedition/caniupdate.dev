import { Boolean, flow, Schema, String } from 'effect';

import { isComparisonRouteParams } from '~/composables/comparisonRouteParams';

export const validateComparisonRouteParams = flow(
  isComparisonRouteParams,
  Boolean.match({
    onTrue: () => true as const,
    onFalse: () => ({ statusCode: 400, statusMessage: 'Invalid comparison route' }),
  }),
);

export const isComparisonPage = Schema.is(Schema.Literal('packageName-versionPair'));

export const comparisonPageTitle = (packageName: string, from: string, to: string): string => {
  const before = String.concat(String.concat(packageName, ' '), from);

  const after = String.concat(String.concat(before, ' -> '), to);

  return String.concat(after, ' · Can I Update?');
};
