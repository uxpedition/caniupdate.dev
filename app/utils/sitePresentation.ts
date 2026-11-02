import { Function, Match, Option, Schema, String } from 'effect';

import type { BuildIdentity } from '#shared/site/buildIdentity';
import { comparisonIdentityPath, substantiveSearch } from '#shared/site/comparisonRouteIdentity';
import { isStableReleaseVersion } from '#shared/site/releaseIdentity';
import { absoluteUrl, PRODUCTION_SITE_ORIGIN } from '#shared/site/siteUrl';

const isString = Schema.is(Schema.String);

const withoutFragment = String.replace(/#[\s\S]*$/, '');

const queryIndex = String.indexOf('?');

const versionSegments = String.split('...');

const shortSha = String.slice(0, 7);

const configuredOrigin = Option.liftPredicate(String.isNonEmpty);

const searchOrEmpty = Option.getOrElse(() => '');

const homepageAddress = Option.map((origin: string) => absoluteUrl(origin, '/'));

const imageAddress = Option.map((origin: string) => absoluteUrl(origin, '/social-preview.png'));

const applicationIdentifier = Option.map((url: string) => `${url}#application`);

const websiteIdentifier = Option.map((url: string) => `${url}#website`);

const mainEntity = Option.map((id: string) => ({ '@id': id }));

const imageType = Option.map(() => 'image/png' as const);

const imageWidth = Option.map(() => 1200);

const imageHeight = Option.map(() => 630);

const imageAlt = Option.map(
  () => 'Compare two versions of one public npm package. The evidence you need to make an informed update decision.',
);

export const canonicalUrl = (
  siteUrl: string,
  route: {
    readonly fullPath: string;
    readonly path: string;
    readonly name?: unknown;
    readonly params: { readonly packageName?: unknown; readonly versionPair?: unknown };
  },
): string | undefined => {
  if (String.isEmpty(siteUrl)) return undefined;

  const fullPath = withoutFragment(route.fullPath);
  const search = searchOrEmpty(Option.map(queryIndex(fullPath), (index) => String.slice(index)(fullPath)));
  const { packageName, versionPair } = route.params;
  const [from = '', to = ''] = isString(versionPair) ? versionSegments(versionPair) : [];

  const path =
    route.name === 'packageName-versionPair' && isString(packageName)
      ? comparisonIdentityPath(packageName, from, to)
      : route.path;

  return `${absoluteUrl(siteUrl, path)}${substantiveSearch(search)}`;
};

type CanonicalLink = { rel: 'canonical'; href: string };

export const canonicalLinks = Function.flow(
  Option.fromUndefinedOr<string | undefined>,
  Option.match({
    onNone: (): CanonicalLink[] => [],
    onSome: (href: string): CanonicalLink[] => [{ rel: 'canonical', href }],
  }),
);

const runtimeIdentity = Match.type<string>().pipe(
  Match.when(PRODUCTION_SITE_ORIGIN, () => 'release' as const),
  Match.when('https://stage.caniupdate.dev', () => 'stage' as const),
  Match.orElse(() => 'dev' as const),
);

const stableVersion = Option.liftPredicate(isStableReleaseVersion);

const versionLabel = Option.map((version: string) => `v${version}`);

export const footerIdentity = (siteUrl: string, releaseVersion: string, buildIdentity: BuildIdentity) => {
  const runtime = runtimeIdentity(siteUrl);
  const productionRuntime = runtime === 'release';
  const productionVersion = productionRuntime ? versionLabel(stableVersion(releaseVersion)) : Option.none();

  const commit = Option.map(Option.fromNullOr(buildIdentity.commitSha), (sha) => ({
    sha,
    shortSha: shortSha(sha),
    url: `${buildIdentity.repositoryUrl}/-/commit/${sha}`,
    label: `View ${runtime} commit ${sha}`,
  }));

  return {
    productionRuntime,
    visible: Option.isSome(commit) && (!productionRuntime || Option.isSome(productionVersion)),
    version: Option.getOrElse(productionVersion, () => (runtime === 'stage' ? 'stage' : 'dev')),
    commit: Option.getOrNull(commit),
  };
};

const title = 'Compare npm Package Versions | Can I Update?';

const description =
  'Compare two versions of one public npm package. Review dependency changes, bundle estimates, and known security advisories. This does not guarantee compatibility.';

const homepageGraph = (homepage: Option.Option<string>) => {
  const homepageUrl = Option.getOrUndefined(homepage);
  const applicationId = applicationIdentifier(homepage);

  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': Option.getOrUndefined(websiteIdentifier(homepage)),
        name: 'Can I Update?',
        description,
        url: homepageUrl,
        mainEntity: Option.getOrUndefined(mainEntity(applicationId)),
      },
      {
        '@type': 'WebApplication',
        '@id': Option.getOrUndefined(applicationId),
        name: 'Can I Update?',
        description,
        url: homepageUrl,
      },
    ],
  };
};

export const homepageMetadata = (siteUrl: string) => {
  const origin = configuredOrigin(siteUrl);
  const homepage = homepageAddress(origin);
  const image = imageAddress(origin);
  const imageUrl = Option.getOrUndefined(image);
  const alt = Option.getOrUndefined(imageAlt(image));

  return {
    head: {
      script: [
        {
          key: 'homepage-structured-data',
          type: 'application/ld+json' as const,
          textContent: homepageGraph(homepage),
        },
      ],
    },
    seo: {
      title,
      description,
      ogType: 'website' as const,
      ogSiteName: 'Can I Update?',
      ogTitle: title,
      ogDescription: description,
      ogImage: imageUrl,
      ogImageType: Option.getOrUndefined(imageType(image)),
      ogImageWidth: Option.getOrUndefined(imageWidth(image)),
      ogImageHeight: Option.getOrUndefined(imageHeight(image)),
      ogImageAlt: alt,
      twitterCard: 'summary_large_image' as const,
      twitterTitle: title,
      twitterDescription: description,
      twitterImage: imageUrl,
      twitterImageAlt: alt,
    },
  };
};
