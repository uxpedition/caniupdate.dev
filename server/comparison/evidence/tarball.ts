import { Effect, Schema, String } from 'effect';
import { HttpClient } from 'effect/http';

import { PackageTarballSchema, type PackageTarball } from '../../../shared/comparison/evidence/tarball.defs';
import type { RegistryVersionManifest } from '../../../shared/comparison/package/package.defs';
import { getPackageTarball } from '../../httpDependencies/npm/tarball';
import { analyzeInstallScripts } from '../installScripts/analyze';
import { cacheKey, runCached } from './cacheLookup';
import { EvidenceCacheMiss, toPackageEvidenceFailure, type PackageEvidenceFailure } from './errors';
import type { ComparisonEvidenceCacheOptions, ComparisonEvidenceServices } from './services';

const ARCHIVE_INSPECTOR_REVISION = 'archive-inspector-v4-install-analysis-v5';

const tarballCacheOptions: ComparisonEvidenceCacheOptions<PackageTarball> = {
  ttlMs: null,
  cacheable: (value) => !String.Equivalence(value.status, 'unavailable'),
  isValid: Schema.is(PackageTarballSchema),
};

const checkTarballUrl = Effect.map(
  (parsed: URL) =>
    String.Equivalence(parsed.origin, 'https://registry.npmjs.org') &&
    String.Equivalence(parsed.username, '') &&
    String.Equivalence(parsed.password, '') &&
    String.Equivalence(parsed.hash, ''),
);

const rejectInvalidTarballUrl = Effect.catch(() => Effect.succeed(false));

const mapEvidenceFailure = Effect.mapError(toPackageEvidenceFailure);

const safeTarballUrl = (url: string): Effect.Effect<boolean> =>
  // URL construction remains lazy and input-owned; only its fixed operators are shared.
  Effect.try(() => new URL(url)).pipe(checkTarballUrl, rejectInvalidTarballUrl);

const withArchiveAdmission = (
  manifest: RegistryVersionManifest,
  services: ComparisonEvidenceServices | undefined,
): Effect.Effect<PackageTarball, PackageEvidenceFailure, HttpClient.HttpClient> => {
  const inspect = getPackageTarball(manifest, (files, sources) =>
    analyzeInstallScripts(manifest.scripts ?? {}, files, sources),
  ).pipe(mapEvidenceFailure);

  const admission = services?.archiveAdmission;

  return admission === undefined ? inspect : admission.withPermit(inspect);
};

export const cachedTarball = Effect.fnUntraced(function* (
  manifest: RegistryVersionManifest,
  services?: ComparisonEvidenceServices,
): Effect.fn.Return<PackageTarball, PackageEvidenceFailure, HttpClient.HttpClient> {
  const validUrl = yield* safeTarballUrl(manifest.dist.tarball);

  if (!validUrl && services?.cacheOnly === true) return yield* Effect.fail(new EvidenceCacheMiss());

  const inspect = (
    validUrl
      ? withArchiveAdmission(manifest, services)
      : getPackageTarball(manifest, (files, sources) => analyzeInstallScripts(manifest.scripts ?? {}, files, sources))
  ).pipe(mapEvidenceFailure);

  if (services?.cache === undefined || !validUrl) return yield* inspect;

  return yield* runCached(
    'tarball',
    cacheKey('archive', {
      revision: ARCHIVE_INSPECTOR_REVISION,
      packageName: manifest.name,
      scripts: manifest.scripts ?? {},
      integrity:
        manifest.dist.integrity === undefined
          ? { algorithm: 'sha1', value: manifest.dist.shasum }
          : { algorithm: 'sri', value: manifest.dist.integrity },
    }),
    inspect,
    services,
    tarballCacheOptions,
  ).pipe(Effect.map((value) => ({ ...value, url: manifest.dist.tarball })));
});
