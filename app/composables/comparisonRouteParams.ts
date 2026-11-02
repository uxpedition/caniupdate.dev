import { Array, flow, Number, Schema, String } from 'effect';

import { PackageNameSchema } from '#shared/comparison/package/package.defs';

const isVersionSelector = flow(String.trim, Schema.is(Schema.String.check(Schema.isBetweenLength(1, 256))));

const hasValidSelectors = Array.every<string>(isVersionSelector);

const VersionPairSchema = Schema.String.check(
  Schema.makeFilter((pair) => {
    const parts = String.split(pair, '...');

    return Number.Equivalence(Array.length(parts), 2) && hasValidSelectors(parts);
  }),
);

export const isComparisonRouteParams = Schema.is(
  Schema.Struct({ packageName: PackageNameSchema, versionPair: VersionPairSchema }),
);
