import { Array, Match, Option, String } from 'effect';

const TRACKING_PARAMETERS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'gclid',
  'dclid',
  'fbclid',
  'msclkid',
] as const;

const withoutFragment = String.replace(/#[\s\S]*$/, '');

const literalScope = String.replace(/^%40/, '@');

const searchSuffix = Match.type<string>().pipe(
  Match.when('', () => ''),
  Match.orElse((search) => `?${search}`),
);

const redirectCode = Match.type<boolean>().pipe(
  Match.when(true, () => 301 as const),
  Match.orElse(() => 302 as const),
);

/** Unknown parameters may change page meaning; only known tracking fields are omitted. */
export const substantiveSearch = (search: string): string => {
  // URLSearchParams owns form encoding and insertion order, including repeated unknown keys.
  const params = new URLSearchParams(withoutFragment(search));

  Array.forEach(TRACKING_PARAMETERS, (key) => params.delete(key));

  return searchSuffix(params.toString());
};

// Vue Router keeps a scoped name's @ literal in the address bar; encode its slash exactly once.
export const comparisonIdentityPath = (packageName: string, from: string, to: string): string =>
  `/${literalScope(encodeURIComponent(packageName))}/${encodeURIComponent(from)}...${encodeURIComponent(to)}`;

export const comparisonRedirect = (
  currentPath: string,
  packageName: string,
  requestedFrom: string,
  requestedTo: string,
  resolvedFrom: string,
  resolvedTo: string,
): { readonly path: string; readonly redirectCode: 301 | 302 } | undefined => {
  const path = comparisonIdentityPath(packageName, resolvedFrom, resolvedTo);

  return Option.getOrUndefined(
    Option.map(
      Option.liftPredicate(path, (target) => currentPath !== target),
      (target) => ({
        path: target,
        redirectCode: redirectCode(requestedFrom === resolvedFrom && requestedTo === resolvedTo),
      }),
    ),
  );
};
