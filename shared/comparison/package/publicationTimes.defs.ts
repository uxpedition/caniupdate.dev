import { DateTime, Option, Schema } from 'effect';

import { PackageNameSchema } from './package.defs';

const EXACT_RELEASE =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export const ExactReleaseSchema = Schema.String.check(Schema.isPattern(EXACT_RELEASE));

export const isExactRelease = Schema.is(ExactReleaseSchema);

const RequestedReleaseSchema = ExactReleaseSchema.check(Schema.isMaxLength(256));

export const PublicationTimestampSchema = Schema.String.check(
  Schema.makeFilter((value) => Option.exists(DateTime.make(value), (date) => DateTime.formatIso(date) === value)),
);

export const PackagePublicationTimesRequestSchema = Schema.Struct({
  packageName: PackageNameSchema,
  from: RequestedReleaseSchema,
  to: RequestedReleaseSchema,
});

export type PackagePublicationTimesRequest = typeof PackagePublicationTimesRequestSchema.Type;

export const ReleasePublicationTimeSchema = Schema.Union([
  Schema.Struct({
    version: ExactReleaseSchema,
    status: Schema.Literal('available'),
    publishedAt: PublicationTimestampSchema,
  }),
  Schema.Struct({ version: ExactReleaseSchema, status: Schema.Literal('unavailable') }),
]);

export const PackagePublicationTimesResponseSchema = Schema.Struct({
  packageName: PackageNameSchema,
  from: ReleasePublicationTimeSchema,
  to: ReleasePublicationTimeSchema,
});

export type PackagePublicationTimesResponse = typeof PackagePublicationTimesResponseSchema.Type;
