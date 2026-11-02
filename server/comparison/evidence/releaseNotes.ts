import {
  Array,
  Effect,
  Equivalence,
  Match,
  Number as Num,
  Order,
  pipe,
  Predicate,
  Result,
  Schema,
  String,
} from 'effect';

import type { PackageRelease, PackageReleaseNotes } from '../../../shared/comparison/evidence/github.defs';
import { compareSemver, isExactSemver } from '../../../shared/comparison/package/compareSemver';
import type { RegistryVersionManifest } from '../../../shared/comparison/package/package.defs';
import {
  getGithubFile,
  listGithubDirectory,
  listGithubReleases,
  type GithubRelease,
  type GithubRepository,
} from '../../httpDependencies/github/client';
import { chooseChangelog, isSafeRef } from './_internals/releaseSelection';

const isScalarString = Schema.is(Schema.String);

const sameString = Equivalence.strictEqual<string>();

const isGitHead = Schema.is(Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/i)));

const encodePathSegments = Array.map(encodeURIComponent);

const joinPathSegments = Array.join('/');

const evidenceStatus = Match.type<boolean>().pipe(
  Match.when(true, () => 'partial' as const),
  Match.orElse(() => 'unavailable' as const),
);

type Source = { repository: GithubRepository; directory: string };

type SourceResult = Result.Result<Source, string>;

type ReleaseListing = Result.Result<{ releases: readonly GithubRelease[]; complete: boolean }, unknown>;

type ChangelogResult = { changelog: PackageReleaseNotes['changelog']; reason: string | null };

const RepositorySchema = Schema.Struct({
  url: Schema.String,
  type: Schema.optionalKey(Schema.String),
  directory: Schema.optionalKey(Schema.String),
});

const decodeRepository = Schema.decodeUnknownResult(RepositorySchema);

const hasControlCharacter: (value: string) => boolean = Schema.is(
  Schema.String.check(Schema.isPattern(/[\x00-\x1f\x7f]/)),
);

const hasUnsafeDirectoryCharacter = Schema.is(Schema.String.check(Schema.isPattern(/[\\%?#]/)));

const isRepositoryShorthand = Schema.is(Schema.String.check(Schema.isPattern(/^[^/:?#]+\/[^/?#]+$/)));

const isDotRepository = Schema.is(Schema.String.check(Schema.isPattern(/^\.+$/)));

const stripGitProtocol = String.replace(/^git\+/i, '');

const expandSshRepository = String.replace(/^git@github\.com:/i, 'https://github.com/');

const expandGithubRepository = String.replace(/^github:/i, 'https://github.com/');

const stripGitSuffix = String.replace(/\.git$/, '');

const matchRepositoryPath = String.match(/^\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+?)\/?$/);

const requireRepositoryPath = Result.fromOption(() => 'malformed repository path');

const malformedRepositoryMetadata = Result.mapError(() => 'malformed repository metadata');

const isGithubHost = Schema.is(Schema.Literals(['github.com', 'www.github.com']));

const isRepositoryProtocol = Schema.is(Schema.Literals(['https:', 'git:', 'ssh:']));

const isRepositoryType = Schema.is(Schema.Literals(['git', 'github', 'https', 'ssh']));

function normalizeDirectory(directory: string): boolean {
  if (String.isEmpty(directory)) return true;

  return (
    !hasControlCharacter(directory) &&
    !hasUnsafeDirectoryCharacter(directory) &&
    String.trim(directory) === directory &&
    Array.every(String.split(directory, '/'), (part) => part !== '' && part !== '.' && part !== '..')
  );
}

function parseRepositoryUrl(raw: string): Result.Result<URL, string> {
  if (String.trim(raw) !== raw || hasControlCharacter(raw)) return Result.fail('malformed repository URL');
  const expanded = pipe(raw, stripGitProtocol, expandSshRepository, expandGithubRepository);
  const value = isRepositoryShorthand(expanded) ? String.concat('https://github.com/', expanded) : expanded;

  // URL parsing is the native Web API primitive; repository policy stays in Result composition.
  return Result.try({ try: () => new URL(value), catch: () => 'malformed repository URL' });
}

function repositoryFromPath(path: string): Result.Result<GithubRepository, string> {
  return Result.gen(function* () {
    const match = yield* pipe(path, matchRepositoryPath, requireRepositoryPath);
    const owner = match[1];
    const repo = stripGitSuffix(match[2] ?? '');

    if (!owner || !repo || isDotRepository(repo)) return yield* Result.fail('malformed repository path');

    return { owner: String.toLowerCase(owner), repo: String.toLowerCase(repo) };
  });
}

function repositoryFromUrl(url: URL): SourceResult {
  return Result.gen(function* () {
    if (!isGithubHost(String.toLowerCase(url.hostname))) return yield* Result.fail('unsupported repository host');

    if (!isRepositoryProtocol(url.protocol)) return yield* Result.fail('unsupported repository protocol');

    if (url.search || url.hash || url.port || url.password) return yield* Result.fail('malformed repository URL');
    const repository = yield* repositoryFromPath(url.pathname);

    return { repository, directory: '' };
  });
}

function normalizeManifestRepository(manifest: RegistryVersionManifest): SourceResult {
  return Result.gen(function* () {
    if (manifest.repository == null) return yield* Result.fail('missing repository metadata');

    const decoded = yield* decodeRepository(
      isScalarString(manifest.repository) ? { url: manifest.repository } : manifest.repository,
    ).pipe(malformedRepositoryMetadata);

    const { url: rawUrl, directory = '', type = 'git' } = decoded;

    if (!isRepositoryType(String.toLowerCase(type))) return yield* Result.fail('unsupported repository type');

    if (!normalizeDirectory(directory)) return yield* Result.fail('unsafe repository directory or traversal');
    const url = yield* parseRepositoryUrl(rawUrl);
    const source = yield* repositoryFromUrl(url);

    return { repository: source.repository, directory };
  });
}

function comparisonSource(from: RegistryVersionManifest, to: RegistryVersionManifest): SourceResult {
  // Normalize both sides in order, even when the source fails, before choosing the failure.
  const source = normalizeManifestRepository(from);
  const target = normalizeManifestRepository(to);

  return Result.gen(function* () {
    const left = yield* source;
    const right = yield* target;

    if (left.repository.owner !== right.repository.owner || left.repository.repo !== right.repository.repo)
      return yield* Result.fail('version manifests identify different GitHub repositories');

    if (left.directory !== right.directory)
      return yield* Result.fail('version manifests identify different repository directories');

    return right;
  });
}

const stripReleaseV = String.replace(/^v/, '');

type MatchedRelease = { release: GithubRelease; version: string };

const releaseOrder = Order.make<PackageRelease>((left, right) => {
  const compared = compareSemver(left.version, right.version);

  return Num.Number.isNaN(compared) ? 0 : Num.sign(compared);
});

function createReleaseVersion(packageName: string, monorepo: boolean) {
  const prefix = String.concat(packageName, '@');
  const startsWithPackage = String.startsWith(prefix);
  const stripPackagePrefix = String.slice(String.length(prefix));

  return (tag: string): string | null => {
    const packageSpecific = startsWithPackage(tag);

    if (monorepo && !packageSpecific) return null;
    const candidate = packageSpecific ? stripPackagePrefix(tag) : tag;
    const version = stripReleaseV(candidate);

    return isExactSemver(version) ? version : null;
  };
}

function matchedVersions(releases: readonly GithubRelease[], packageName: string, monorepo: boolean) {
  const releaseVersion = createReleaseVersion(packageName, monorepo);

  return Array.reduce(releases, Array.empty<MatchedRelease>(), (matched, release) => {
    if (release.draft) return matched;
    const version = releaseVersion(release.tag_name);

    if (version !== null) matched.push({ release, version });

    return matched;
  });
}

// Overflowing numeric prerelease identifiers can produce NaN; native <= excludes it, Number.Order does not.
const isAtMostZero = Predicate.and(Predicate.not(Num.Number.isNaN), Num.isLessThanOrEqualTo(0));

function releaseEvidence(listing: ReleaseListing, packageName: string, from: string, to: string, monorepo: boolean) {
  if (Result.isFailure(listing)) return { releases: [], reasons: ['GitHub releases request failed'] };

  const releases = Array.reduce(
    matchedVersions(listing.success.releases, packageName, monorepo),
    Array.empty<PackageRelease>(),
    (selected, { release, version }) => {
      if (Num.isGreaterThan(compareSemver(version, from), 0) && isAtMostZero(compareSemver(version, to))) {
        selected.push({
          version,
          tag: release.tag_name,
          name: release.name,
          body: release.body ?? '',
          url: release.html_url,
        });
      }

      return selected;
    },
  );

  // This result is newly owned; Effect's immutable sort would copy it again.
  releases.sort(releaseOrder);

  const reasons: string[] = [];

  if (!listing.success.complete) reasons.push('GitHub release pagination was truncated');

  if (Array.isArrayEmpty(releases))
    reasons.push('no unambiguous GitHub release tags matched the requested semver interval');

  if (Array.some(releases, (release) => String.isEmpty(String.trim(release.body))))
    reasons.push('some matched releases have no release notes');

  return { releases, reasons };
}

const fetchChangelog = Effect.fn('Github.fetchChangelog')(function* (source: Source, ref: string, token?: string) {
  const entries = yield* listGithubDirectory(source.repository, source.directory, ref, token).pipe(Effect.result);

  if (Result.isFailure(entries)) return { changelog: null, reason: 'GitHub changelog directory request failed' };
  const entry = chooseChangelog(entries.success, source.directory);

  if (entry === undefined) return { changelog: null, reason: 'no package changelog was found at the pinned ref' };
  const file = yield* getGithubFile(source.repository, entry.path, ref, token).pipe(Effect.result);

  if (Result.isFailure(file)) return { changelog: null, reason: 'GitHub changelog file request failed' };

  if (String.isEmpty(String.trim(file.success))) return { changelog: null, reason: 'the pinned changelog is empty' };
  // URI component encoding is the native Web API boundary.
  const path = pipe(entry.path, String.split('/'), encodePathSegments, joinPathSegments);

  return {
    changelog: {
      body: file.success,
      url: `https://github.com/${source.repository.owner}/${source.repository.repo}/blob/${encodeURIComponent(ref)}/${path}`,
      path: entry.path,
      ref,
    },
    reason: null,
  };
});

const PackageIdentitySchema = Schema.Struct({ name: Schema.String, version: Schema.String });

const decodePackageIdentity = Schema.decodeUnknownEffect(Schema.fromJsonString(PackageIdentitySchema));

const verifyPackageTag = Effect.fn('Github.verifyPackageTag')(function* (
  source: Source,
  tag: string,
  packageName: string,
  targetVersion: string,
  token?: string,
) {
  const identity = yield* getGithubFile(source.repository, `${source.directory}/package.json`, tag, token).pipe(
    Effect.flatMap(decodePackageIdentity),
    Effect.result,
  );

  return (
    Result.isSuccess(identity) &&
    sameString(identity.success.name, packageName) &&
    sameString(identity.success.version, targetVersion)
  );
});

function targetReleaseMatches(listing: ReleaseListing, packageName: string, targetVersion: string) {
  if (Result.isFailure(listing) || !listing.success.complete) return [];

  return Array.filter(
    matchedVersions(listing.success.releases, packageName, false),
    ({ version }) => compareSemver(version, targetVersion) === 0,
  );
}

const fallbackChangelog = Effect.fn('Github.fallbackChangelog')(function* (
  listing: ReleaseListing,
  source: Source,
  packageName: string,
  targetVersion: string,
  token?: string,
) {
  const matches = targetReleaseMatches(listing, packageName, targetVersion);
  const monorepo = source.directory !== '';
  const startsWithPackage = String.startsWith(String.concat(packageName, '@'));
  const packageMatches = Array.filter(matches, ({ release }) => startsWithPackage(release.tag_name));
  const eligible = monorepo && Array.isArrayNonEmpty(packageMatches) ? packageMatches : matches;
  const tag = Array.length(eligible) === 1 ? eligible[0]?.release.tag_name : undefined;

  if (tag === undefined || !isSafeRef(tag))
    return { changelog: null, reason: 'no unambiguous pinned target ref is available for the changelog' };

  // A repository-wide tag does not establish package ownership. Verify the target package
  // at that same ref, and use only its changelog, not potentially unrelated release prose.
  if (
    monorepo &&
    Array.isArrayEmpty(packageMatches) &&
    !(yield* verifyPackageTag(source, tag, packageName, targetVersion, token))
  )
    return { changelog: null, reason: 'the target tag does not provide a verified package name and version' };

  return yield* fetchChangelog(source, tag, token);
});

function toReleaseNotes(
  listing: ReleaseListing,
  releases: PackageRelease[],
  reasons: string[],
  evidence: ChangelogResult,
): PackageReleaseNotes {
  if (evidence.reason !== null) reasons.push(evidence.reason);
  const hasEvidence = Result.isSuccess(listing) || evidence.changelog !== null;

  return {
    status: Array.isArrayEmpty(reasons) ? 'available' : evidenceStatus(hasEvidence),
    reasons,
    releases,
    changelog: evidence.changelog,
  };
}

export const getPackageReleaseNotes = Effect.fn('Github.getPackageReleaseNotes')(function* (
  packageName: string,
  from: RegistryVersionManifest,
  to: RegistryVersionManifest,
  token?: string,
) {
  const source = comparisonSource(from, to);

  if (Result.isFailure(source))
    return {
      status: 'unavailable',
      reasons: [source.failure],
      releases: [],
      changelog: null,
    } satisfies PackageReleaseNotes;
  // Only a commit hash from npm can start a pinned changelog independently of release discovery.
  const ref = isScalarString(to.gitHead) && isGitHead(to.gitHead) ? to.gitHead : null;

  const { listing, pinned } = yield* Effect.all(
    {
      listing: listGithubReleases(source.success.repository, token).pipe(Effect.result),
      pinned:
        ref === null ? Effect.succeed({ changelog: null, reason: null }) : fetchChangelog(source.success, ref, token),
    },
    { concurrency: 2 },
  );

  const { releases, reasons } = releaseEvidence(
    listing,
    packageName,
    from.version,
    to.version,
    source.success.directory !== '',
  );

  const evidence =
    ref === null ? yield* fallbackChangelog(listing, source.success, packageName, to.version, token) : pinned;

  return toReleaseNotes(listing, releases, reasons, evidence);
});
