import { Array, Function, Number, Schema, String } from 'effect';

import type { ComparisonVersion, PackageComparison } from '../comparison.defs';
import type { PackageReleaseNotes } from '../evidence/github.defs';

export type BriefingInput = {
  packageName: string;
  from: ComparisonVersion;
  to: ComparisonVersion;
  comparison: PackageComparison;
  releaseNotes: PackageReleaseNotes;
};

export const BriefingSourceSchema = Schema.Struct({
  /**
   * The citation number bullets use: a 1-based packet position inside the evidence packet, and the 0-based display
   * position inside a briefing response, where uncited sources are dropped.
   */
  number: Schema.Int,
  id: Schema.String,
  kind: Schema.Literals(['fact', 'maintainer', 'coverage']),
  label: Schema.String,
  urls: Schema.Array(Schema.String),
  text: Schema.String,
});

export type BriefingSource = typeof BriefingSourceSchema.Type;

/** An evidence source before the packer assigns its 1-based packet position. */
export type BriefingSourceDraft = Omit<BriefingSource, 'number'>;

export const BRIEFING_EVIDENCE_MAX_BYTES = 48 * 1024;

const BRIEFING_EVIDENCE_MAX_SOURCES = 64;

const textEncoder = new TextEncoder();

const isNonBlankIdentity = Function.flow(String.trim, String.isNonEmpty);

const isBoundedSourceCount = Number.isLessThanOrEqualTo(BRIEFING_EVIDENCE_MAX_SOURCES);

const isBoundedEvidenceBytes = Number.isLessThanOrEqualTo(BRIEFING_EVIDENCE_MAX_BYTES);

// Effect's array quantifier retains native every's indexes, short-circuiting and skipped sparse slots.
const hasPacketSourcePositions = Array.every<BriefingSource>(
  (source, position) => source.number === Number.increment(position),
);

const EvidenceIdentitySchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.makeFilter(isNonBlankIdentity, { expected: 'a nonblank evidence identity' }),
);

/** Internal packet returned by the evidence Durable Object and sent to the briefing model. */
export const BriefingEvidenceSchema = Schema.Struct({
  packageName: EvidenceIdentitySchema,
  from: EvidenceIdentitySchema,
  to: EvidenceIdentitySchema,
  sources: Schema.Array(BriefingSourceSchema),
  gaps: Schema.Array(Schema.String),
}).check(
  Schema.makeFilter(
    (evidence) =>
      isBoundedSourceCount(evidence.sources.length) &&
      hasPacketSourcePositions(evidence.sources) &&
      // Native JSON serialization and TextEncoder define the packet's wire bytes, including UTF-16 replacement.
      isBoundedEvidenceBytes(textEncoder.encode(JSON.stringify(evidence)).byteLength),
    { expected: 'bounded briefing evidence numbered by packet position' },
  ),
);

export type BriefingEvidence = typeof BriefingEvidenceSchema.Type;

export const BriefingBulletSchema = Schema.Struct({
  kind: Schema.Literals(['change', 'migration', 'coverage']),
  basis: Schema.Literals(['fact', 'maintainer', 'inference']),
  text: Schema.String,
  evidenceNumbers: Schema.Array(Schema.Int),
});

export type BriefingBullet = typeof BriefingBulletSchema.Type;

export const AvailablePackageBriefingSchema = Schema.Struct({
  status: Schema.Literal('available'),
  model: Schema.String,
  bullets: Schema.Array(BriefingBulletSchema),
  sources: Schema.Array(BriefingSourceSchema),
});

export type AvailablePackageBriefing = typeof AvailablePackageBriefingSchema.Type;

export type BriefingUnavailableReason =
  | 'not-configured'
  | 'invalid-config'
  | 'provider-error'
  | 'cache-error'
  | 'timeout'
  | 'invalid-response';

export type PackageBriefing =
  | AvailablePackageBriefing
  | { status: 'unavailable'; reason: BriefingUnavailableReason; bullets: readonly []; sources: readonly [] };
