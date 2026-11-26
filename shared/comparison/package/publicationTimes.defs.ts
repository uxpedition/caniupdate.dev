import { DateTime, Option, Record, Schema, String } from 'effect';

import { PackageNameSchema } from './package.defs';

const EXACT_RELEASE =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export const ExactReleaseSchema = Schema.String.check(Schema.isPattern(EXACT_RELEASE));

export const isExactRelease = Schema.is(ExactReleaseSchema);

const RequestedReleaseSchema = ExactReleaseSchema.check(Schema.isMaxLength(256));

export const PublicationTimestampSchema = Schema.String.check(
  Schema.makeFilter((value) => Option.exists(DateTime.make(value), (date) => DateTime.formatIso(date) === value)),
);

export const RegistryPublicationTimesSchema = Schema.Struct({
  name: PackageNameSchema,
  versions: Schema.Record(Schema.String, Schema.Unknown),
  time: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});

export const PackagePublicationTimesIndexSchema = Schema.Struct({
  packageName: PackageNameSchema,
  status: Schema.Literals(['available', 'partial', 'unavailable']),
  publishedAtByVersion: Schema.Record(ExactReleaseSchema, PublicationTimestampSchema),
}).check(
  Schema.makeFilter(
    (index) =>
      String.Equivalence(index.status, 'unavailable') === Record.isEmptyReadonlyRecord(index.publishedAtByVersion),
  ),
);

export type PackagePublicationTimesIndex = typeof PackagePublicationTimesIndexSchema.Type;

export const PackagePublicationTimesRequestSchema = Schema.Struct({
  packageName: PackageNameSchema,
  from: RequestedReleaseSchema,
  to: RequestedReleaseSchema,
});

export type PackagePublicationTimesRequest = typeof PackagePublicationTimesRequestSchema.Type;

const PublicationSideSchema = Schema.Union([
  Schema.Struct({
    version: ExactReleaseSchema,
    status: Schema.Literal('available'),
    publishedAt: PublicationTimestampSchema,
  }),
  Schema.Struct({ version: ExactReleaseSchema, status: Schema.Literal('unavailable') }),
]);

export const PackagePublicationTimesResponseSchema = Schema.Struct({
  packageName: PackageNameSchema,
  from: PublicationSideSchema,
  to: PublicationSideSchema,
});

export type PackagePublicationTimesResponse = typeof PackagePublicationTimesResponseSchema.Type;
