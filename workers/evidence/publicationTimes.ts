import { Effect, Option, Record, Schema, String } from 'effect';

import type { ArchiveAdmission, ComparisonEvidenceCache } from '../../server/comparison/evidence/services';
import { getPackagePublicationTimes } from '../../server/httpDependencies/npm/publicationTimes';
import {
  PackagePublicationTimesIndexSchema,
  type PackagePublicationTimesIndex,
  type PackagePublicationTimesRequest,
  type PackagePublicationTimesResponse,
} from '../../shared/comparison/package/publicationTimes.defs';

const TTL_MS = 1_800_000;

class IncompletePublicationTimes extends Error {
  constructor(readonly index: PackagePublicationTimesIndex) {
    super('Publication index is incomplete');
  }
}

export function getCachedPublicationTimes(
  cache: ComparisonEvidenceCache,
  packageName: string,
  admission: ArchiveAdmission,
) {
  const decode = Schema.decodeUnknownOption(
    PackagePublicationTimesIndexSchema.check(
      Schema.makeFilter(
        (index) => String.Equivalence(index.packageName, packageName) && String.Equivalence(index.status, 'available'),
      ),
    ),
    { onExcessProperty: 'error' },
  );

  const valid = (value: unknown): value is PackagePublicationTimesIndex => Option.isSome(decode(value));

  return cache
    .load(
      `package-publication-times-v1:${packageName}`,
      async () => {
        const index = await Effect.runPromise(admission.withPermit(getPackagePublicationTimes(packageName)));

        if (!String.Equivalence(index.status, 'available')) throw new IncompletePublicationTimes(index);

        return index;
      },
      { ttlMs: TTL_MS, cacheable: valid, isValid: valid },
    )
    .catch((cause: unknown) => {
      if (cause instanceof IncompletePublicationTimes) return cause.index;
      throw cause;
    });
}

const projectSide = (index: PackagePublicationTimesIndex, version: string): PackagePublicationTimesResponse['from'] =>
  Option.match(Record.get(index.publishedAtByVersion, version), {
    onNone: () => ({ version, status: 'unavailable' }),
    onSome: (publishedAt) => ({ version, status: 'available', publishedAt }),
  });

export function projectPublicationTimes(
  index: PackagePublicationTimesIndex,
  request: PackagePublicationTimesRequest,
): PackagePublicationTimesResponse {
  return {
    packageName: request.packageName,
    from: projectSide(index, request.from),
    to: projectSide(index, request.to),
  };
}
