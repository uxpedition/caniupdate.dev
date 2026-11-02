import { Effect, Schema, String } from 'effect';
import { FetchHttpClient, HttpClient } from 'effect/http';

import type { ArchiveAdmission, ComparisonEvidenceCache } from '../../server/comparison/evidence/services';
import { getRegistryJson } from '../../server/httpDependencies/npm/registry';
import {
  ParsedPackageMetadataSchema,
  RegistryPackageMetadataSchema,
  toPackageMetadata,
} from '../../shared/comparison/package/package.defs';

const METADATA_TTL_MS = 1_800_000;

const decodeRegistryMetadata = Schema.decodeUnknownEffect(RegistryPackageMetadataSchema);

const metadataCacheable = () => true;

/** One package object shares successful metadata across callers; failed refreshes never become cached values. */
export function getCachedPackageMetadata(
  cache: ComparisonEvidenceCache,
  packageName: string,
  admission: ArchiveAdmission,
) {
  return cache.load(
    `package-metadata-v1:${packageName}`,
    () =>
      Effect.runPromise(
        Effect.gen(function* () {
          // The registry client accepts an already encoded URL path; encode the package component exactly once.
          const response = yield* getRegistryJson(`/${encodeURIComponent(packageName)}`, {
            accept: 'application/vnd.npm.install-v1+json',
          });

          const decoded = yield* decodeRegistryMetadata(response);

          if (!String.Equivalence(decoded.name, packageName))
            return yield* Effect.fail(new Error('Registry package identity mismatch'));

          return toPackageMetadata(decoded);
        }).pipe(
          Effect.provideService(HttpClient.TracerPropagationEnabled, false),
          Effect.provide(FetchHttpClient.layer),
          (load) => admission.withPermit(load),
        ),
      ),
    {
      ttlMs: METADATA_TTL_MS,
      cacheable: metadataCacheable,
      isValid: Schema.is(
        ParsedPackageMetadataSchema.check(
          Schema.makeFilter((metadata) => String.Equivalence(metadata.name, packageName)),
        ),
      ),
    },
  );
}
