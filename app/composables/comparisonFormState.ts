import { String } from 'effect';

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

// Vue observes these writes on the existing proxy, including their order; replacing/assigning a new draft differs.
export const resetComparisonFormDraft = (draft: ComparisonFormDraft): void => {
  draft.fromVersionSelection = null;
  draft.toVersionSelection = null;
  draft.selectedPackage = null;
  draft.searchTerm = '';
};
