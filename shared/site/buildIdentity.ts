import { Array, Function, Match, Predicate, Result, Schema, String } from 'effect';

export type BuildIdentity =
  | { readonly commitSha: null; readonly repositoryUrl: null }
  | { readonly commitSha: string; readonly repositoryUrl: string };

// Keep the build SHA's existing `$` semantics, independently of release-receipt validation.
const CommitShaSchema = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/));

const decodeCommitSha = Function.flow(
  Schema.decodeUnknownResult(CommitShaSchema),
  Result.mapError(
    () => new Error('NUXT_BUILD_COMMIT_SHA must be a full 40-character lowercase hexadecimal commit SHA.'),
  ),
);

const repositoryUrlError = () => new Error('NUXT_BUILD_REPOSITORY_URL must be an HTTPS GitLab project URL.');

const RepositoryInputSchema = Schema.String.check(Schema.isTrimmed());

const isRepositoryOrigin = Schema.is(
  Schema.Struct({
    protocol: Schema.Literal('https:'),
    username: Schema.Literal(''),
    password: Schema.Literal(''),
    search: Schema.Literal(''),
    hash: Schema.Literal(''),
  }),
);

const isProjectSegments = Schema.is(
  Schema.Array(
    Schema.String.check(
      Schema.isMinLength(1),
      Schema.makeFilter(Predicate.not(Schema.is(Schema.Literals(['.', '..'])))),
    ),
  ).check(Schema.isMinLength(2)),
);

const isProjectPath = Function.flow(String.split('/'), Array.drop(1), isProjectSegments);

const parseProjectPath = Function.flow(
  String.replace(/\/$/, ''),
  Result.succeed,
  Result.filterOrFail(isProjectPath, repositoryUrlError),
);

const parseRepositoryUrl = Function.flow(
  Schema.decodeUnknownResult(RepositoryInputSchema),
  Result.mapError(repositoryUrlError),
  Result.flatMap((value) =>
    // WHATWG parsing owns URL normalization; admission and projection remain in the Result pipeline.
    Result.try({ try: () => new URL(value), catch: repositoryUrlError }),
  ),
  Result.filterOrFail(isRepositoryOrigin, repositoryUrlError),
  Result.flatMap((url) => parseProjectPath(url.pathname).pipe(Result.map((path) => `${url.origin}${path}`))),
);

const isAbsent = Schema.is(Schema.Union([Schema.Undefined, Schema.Literal('')]));

const isPresent = Schema.is(Schema.String.check(Schema.isMinLength(1)));

const buildIdentity = Match.type<{
  readonly commitSha: string | undefined;
  readonly repositoryUrl: string | undefined;
}>().pipe(
  Match.when({ commitSha: isAbsent, repositoryUrl: isAbsent }, () =>
    Result.succeed<BuildIdentity>({ commitSha: null, repositoryUrl: null }),
  ),
  Match.when({ commitSha: isPresent, repositoryUrl: isPresent }, ({ commitSha, repositoryUrl }) =>
    Result.gen(function* () {
      const sha = yield* decodeCommitSha(commitSha);
      const repository = yield* parseRepositoryUrl(repositoryUrl);

      return { commitSha: sha, repositoryUrl: repository };
    }),
  ),
  Match.orElse(() =>
    Result.fail(new Error('NUXT_BUILD_COMMIT_SHA and NUXT_BUILD_REPOSITORY_URL must be configured together.')),
  ),
);

export const parseBuildIdentity = (commitSha: string | undefined, repositoryUrl: string | undefined): BuildIdentity =>
  Result.getOrThrow(buildIdentity({ commitSha, repositoryUrl }));
