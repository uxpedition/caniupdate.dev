import { Match, Option, Predicate, Result, Schema } from 'effect';

import { TelemetryComparisonPackageSchema, TelemetryComparisonVersionSchema } from './telemetry.schema';

const isPackage = Schema.is(TelemetryComparisonPackageSchema);

const isVersion = Schema.is(TelemetryComparisonVersionSchema);

const resolvedVersion = Match.type<string | { readonly version: string }>().pipe(
  Match.when(Predicate.isString, (version) => version),
  Match.orElse((resolved) => resolved.version),
);

const packageEvidence = Option.liftPredicate(isPackage);

const versionEvidence = Option.liftPredicate(isVersion);

const noAttributes = (): ComparisonTelemetryAttributes => ({});

const attributesOrEmpty = Option.getOrElse(noAttributes);

const readableAttributesOrEmpty = Result.getOrElse(noAttributes);

type ComparisonTelemetryKey = 'comparison.package.name' | 'comparison.version.from' | 'comparison.version.to';

export type ComparisonTelemetryAttributes = Partial<Record<ComparisonTelemetryKey, string>>;

/** Call only with registry-resolved identity. Rejected inputs and requested selectors are not diagnostics. */
export const comparisonTelemetryAttributes = (comparison: {
  readonly packageName: string;
  readonly from: string | { readonly version: string };
  readonly to: string | { readonly version: string };
}): ComparisonTelemetryAttributes => {
  return readableAttributesOrEmpty(
    Result.try(() => {
      // Read all three properties before either conditional version read. The native trap boundary stays synchronous.
      const { packageName, from: resolvedFrom, to: resolvedTo } = comparison;
      const from = resolvedVersion(resolvedFrom);
      const to = resolvedVersion(resolvedTo);

      return attributesOrEmpty(
        Option.gen(function* () {
          yield* packageEvidence(packageName);
          yield* versionEvidence(from);
          yield* versionEvidence(to);

          return {
            'comparison.package.name': packageName,
            'comparison.version.from': from,
            'comparison.version.to': to,
          };
        }),
      );
    }),
  );
};
