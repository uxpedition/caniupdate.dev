import { Effect, Option, Schema, String } from 'effect';

import type { ArchiveAdmission, ComparisonEvidenceCache } from '../../server/comparison/evidence/services';
import { getReleasePublishedAt } from '../../server/httpDependencies/depsDev/publicationTimes';
import { PackageNameSchema } from '../../shared/comparison/package/package.defs';
import {
  type PackagePublicationTimesRequest,
  type PackagePublicationTimesResponse,
  ReleasePublicationTimeSchema,
} from '../../shared/comparison/package/publicationTimes.defs';

const TTL_MS = 3_600_000;

const PublicationRecordSchema = Schema.Struct({
  packageName: PackageNameSchema,
  release: ReleasePublicationTimeSchema,
});

type PublicationRecord = typeof PublicationRecordSchema.Type;

const getCachedRelease = Effect.fnUntraced(function* (
  cache: ComparisonEvidenceCache,
  packageName: string,
  version: string,
  admission: ArchiveAdmission,
) {
  const decode = Schema.decodeUnknownOption(
    PublicationRecordSchema.check(
      Schema.makeFilter(
        (record) =>
          String.Equivalence(record.packageName, packageName) && String.Equivalence(record.release.version, version),
      ),
    ),
    { onExcessProperty: 'error' },
  );

  const valid = (value: unknown): value is PublicationRecord => Option.isSome(decode(value));

  const load = admission.withPermit(getReleasePublishedAt(packageName, version)).pipe(
    Effect.map((publishedAt): PublicationRecord => ({
      packageName,
      release: Option.match(publishedAt, {
        onNone: () => ({ version, status: 'unavailable' }),
        onSome: (date) => ({ version, status: 'available', publishedAt: date }),
      }),
    })),
  );

  const record = yield* Effect.tryPromise(() =>
    cache.load(`deps-dev-publication-time-v1:${packageName}:${version}`, () => Effect.runPromise(load), {
      ttlMs: TTL_MS,
      cacheable: valid,
      isValid: valid,
    }),
  );

  return record.release;
});

export const getCachedPublicationTimes = Effect.fnUntraced(function* (
  cache: ComparisonEvidenceCache,
  { packageName, from, to }: PackagePublicationTimesRequest,
  admission: ArchiveAdmission,
) {
  const fromRelease = getCachedRelease(cache, packageName, from, admission);

  if (String.Equivalence(from, to)) {
    const release = yield* fromRelease;

    return { packageName, from: release, to: release } satisfies PackagePublicationTimesResponse;
  }

  // Let both independent cache loads settle before returning, even if one of them failed.
  const [fromResult, toResult] = yield* Effect.all([fromRelease, getCachedRelease(cache, packageName, to, admission)], {
    concurrency: 2,
    mode: 'result',
  });

  return {
    packageName,
    from: yield* Effect.fromResult(fromResult),
    to: yield* Effect.fromResult(toResult),
  } satisfies PackagePublicationTimesResponse;
});
