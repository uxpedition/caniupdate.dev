import { Option, String } from 'effect';

export const TAG_OPTION_PREFIX = 'tag:';

export const VERSION_OPTION_PREFIX = 'version:';

export const versionSelectionLabel = (value: string | null) =>
  Option.fromNullOr(value).pipe(Option.map(String.replace(/^(?:tag:|version:)/, '')), Option.getOrUndefined);

export interface ComparisonFormDraft {
  searchTerm: string;
  selectedPackage: string | null;
  fromVersionSelection: string | null;
  toVersionSelection: string | null;
}

export interface ComparisonRouteIdentity {
  packageName: string;
  fromVersion: string;
  toVersion: string;
}

export interface FormBounds {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface ComparisonFormRelocation {
  id: number;
  targetPath: string;
  source: FormBounds;
}

// Nuxt useState invokes this native initializer per owner; never share a mutable default draft.
export const emptyComparisonFormDraft = (): ComparisonFormDraft => ({
  searchTerm: '',
  selectedPackage: null,
  fromVersionSelection: null,
  toVersionSelection: null,
});

// Native URI encoding keeps a scoped name in one segment and preserves malformed-surrogate URIError.
export const comparisonPath = ({ packageName, fromVersion, toVersion }: ComparisonRouteIdentity): string =>
  String.concat(String.concat('/', encodeURIComponent(packageName)), `/${fromVersion}...${toVersion}`);
