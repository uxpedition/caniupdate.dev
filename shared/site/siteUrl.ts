/**
 * The site's public origin — `NUXT_PUBLIC_SITE_URL` — names the scheme, host, and optional port this deployment
 * publishes under. Everything absolute (canonical links, social URLs, the sitemap) is built from this value, so
 * it is never derived from a request's `Host` or forwarded headers: a dev hostname or an alias cannot leak into a
 * canonical address. A configured value must therefore be an origin and nothing else — a path, query, fragment, or
 * credential is a configuration error, not a silently ignored part of a URL.
 */

import { Match, Option, Result, Schema, String } from 'effect';

export const PRODUCTION_SITE_ORIGIN = 'https://caniupdate.dev';

export type SiteOriginParse =
  | { readonly ok: true; readonly origin: string }
  | { readonly ok: false; readonly reason: string };

/** This machine's own address as the URL parser writes it: `localhost`, dotted IPv4, or bracketed IPv6. */
const isLocalHostname = Schema.is(
  Schema.String.check(Schema.isPattern(/^(?:localhost|\[[0-9a-f:.]+\]|\d{1,3}(?:\.\d{1,3}){3})$/)),
);

const withoutQueryOrFragment = String.replace(/[?#][\s\S]*$/, '');

/** Why `url` cannot serve as a public origin, or `undefined` when it can. */
const originRejection = Match.type<URL>().pipe(
  Match.when(
    (url) => url.username !== '' || url.password !== '',
    () => 'must not contain credentials',
  ),
  Match.when(
    (url) => url.pathname !== '/' || url.search !== '' || url.hash !== '',
    () => 'must be an origin without a path, query, or fragment',
  ),
  // Plain http is meaningful for local dev addresses, but public hostnames require https.
  Match.when(
    (url) => url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalHostname(url.hostname)),
    () => 'must use https, or http for a local address',
  ),
  Match.orElse(() => undefined),
);

const parsedOrigin = Result.match({
  onFailure: (): SiteOriginParse => ({
    ok: false,
    reason: 'must be an absolute URL, for example https://caniupdate.dev',
  }),
  onSuccess: (url: URL): SiteOriginParse =>
    Option.match(Option.fromUndefinedOr(originRejection(url)), {
      onNone: () => ({ ok: true, origin: url.origin }),
      onSome: (reason) => ({ ok: false, reason }),
    }),
});

const parseOriginCandidate = Match.type<string>().pipe(
  Match.when('', (): SiteOriginParse => ({ ok: false, reason: 'is not set' })),
  // URL parsing is the platform primitive; origin acceptance remains the policy above.
  Match.orElse((candidate): SiteOriginParse => parsedOrigin(Result.try(() => new URL(candidate)))),
);

const originOrEmpty = Option.getOrElse(() => '');

/** The normalized origin in `value`, or why `value` cannot serve as one. */
export const parseSiteOrigin = (value: string | undefined): SiteOriginParse =>
  parseOriginCandidate(String.trim(originOrEmpty(Option.fromUndefinedOr(value))));

/**
 * The absolute address of `path` under `origin`. The path is assigned rather than concatenated so the URL parser
 * handles it: an encoded scoped-package name keeps its `%2F` and a prerelease identifier keeps its hyphens and dots,
 * while a caller that passes a query or fragment gets an address that carries neither — canonical addresses never do.
 */
export const absoluteUrl = (origin: string, path: string): string => {
  const url = new URL(origin);

  url.pathname = withoutQueryOrFragment(path);

  return url.href;
};
