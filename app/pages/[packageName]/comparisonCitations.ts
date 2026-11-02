import { flow, String as Str } from 'effect';

const normalizeCitation = flow(
  Str.replace(/([a-z])([A-Z])/g, '$1-$2'),
  Str.toLowerCase,
  Str.replace(/[^a-z0-9]+/g, '-'),
  Str.replace(/^-+|-+$/g, ''),
);

const isComparison = Str.startsWith('comparison.');

/**
 * The anchor a citation jumps to. Computed comparison facts are anchored by the comparison row that renders them
 * (`comparison.node` → `comparison-node`), every other source by its own evidence row.
 */
export function citationAnchorId(sourceId: string): string {
  const normalized = normalizeCitation(sourceId);

  return isComparison(sourceId) ? normalized : `evidence-${normalized}`;
}
