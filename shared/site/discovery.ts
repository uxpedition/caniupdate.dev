import { Array, Match, String, flow } from 'effect';

import { comparisonIdentityPath } from './comparisonRouteIdentity';
import { REVIEWED_COMPARISONS } from './reviewedComparisons';
import { absoluteUrl } from './siteUrl';

export const INDEXABLE_STATIC_PATHS: readonly string[] = ['/', '/about', '/privacy'];

const escapeXml = flow(
  String.replaceAll('&', '&amp;'),
  String.replaceAll('<', '&lt;'),
  String.replaceAll('>', '&gt;'),
  String.replaceAll('"', '&quot;'),
  String.replaceAll("'", '&apos;'),
);

const reviewedPath = ({ packageName, from, to }: (typeof REVIEWED_COMPARISONS)[number]): string =>
  comparisonIdentityPath(packageName, from, to);

const discoveryPaths = Match.type<boolean>().pipe(
  Match.when(true, () => Array.appendAll(INDEXABLE_STATIC_PATHS, Array.map(REVIEWED_COMPARISONS, reviewedPath))),
  Match.orElse(() => []),
);

/** Discovery reads reviewed identities, never providers. Response-time declaration failures still enforce noindex. */
export const renderSitemap = (origin: string, indexingEnabled: boolean): string => {
  const paths = discoveryPaths(origin !== '' && indexingEnabled);

  const entries = Array.join(
    Array.map(paths, (path) => `\n  <url><loc>${escapeXml(absoluteUrl(origin, path))}</loc></url>`),
    '',
  );

  // Review dates are not content modification dates; omit lastmod until that history is available.
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}\n</urlset>\n`;
};

const robotsSitemap = Match.fn((origin: string, indexingEnabled: boolean) => origin !== '' && indexingEnabled).pipe(
  Match.when(true, (_enabled, origin) => `\nSitemap: ${absoluteUrl(origin, '/sitemap.xml')}\n`),
  Match.orElse(() => ''),
);

export const renderRobots = (origin: string, indexingEnabled: boolean): string =>
  `User-agent: *\nAllow: /\n${robotsSitemap(origin, indexingEnabled)}`;
