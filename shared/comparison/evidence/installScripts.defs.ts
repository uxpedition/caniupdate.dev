import { Predicate, Schema } from 'effect';

import { PackageNameSchema } from '../package/package.defs';

const BoundedText = Schema.String.check(Schema.isMaxLength(4096));

const isSourcePathText = Predicate.not(Schema.is(Schema.String.check(Schema.isPattern(/[\u0000-\u001f\u007f\\]/))));

// Match forbidden whole segments without materializing a split array; no flags retain search state.
const hasSourcePathSegments = Predicate.not(
  Schema.is(Schema.String.check(Schema.isPattern(/(?:^|\/)\.{0,2}(?:\/|$)/))),
);

const SourcePath = Schema.String.check(
  Schema.isMaxLength(4096),
  Schema.makeFilter(Predicate.and(isSourcePathText, hasSourcePathSegments), {
    expected: 'a package-relative source path',
  }),
);

const Line = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

const Status = Schema.Literals(['available', 'partial', 'unavailable']);

export const InstallFindingSchema = Schema.Struct({
  script: BoundedText,
  kind: Schema.Literals([
    'network',
    'process',
    'file-read',
    'file-open',
    'file-write',
    'file-delete',
    'environment',
    'dynamic-code',
    'native-build',
  ]),
  path: SourcePath,
  line: Line,
  endLine: Line,
  excerpt: Schema.String.check(Schema.isMaxLength(600)),
  detail: BoundedText,
});

export type InstallFinding = typeof InstallFindingSchema.Type;

export const InstallAnalysisSchema = Schema.Struct({
  status: Status,
  reasons: Schema.Array(BoundedText).check(Schema.isMaxLength(32)),
  uninspectedPackages: Schema.Array(PackageNameSchema).check(Schema.isMaxLength(64)),
  scripts: Schema.Array(
    Schema.Struct({
      name: BoundedText,
      command: BoundedText,
      origin: Schema.Literals(['declared', 'implicit']),
      files: Schema.Array(SourcePath).check(Schema.isMaxLength(64)),
    }),
  ).check(Schema.isMaxLength(16)),
  findings: Schema.Array(InstallFindingSchema).check(Schema.isMaxLength(64)),
});

export type InstallAnalysis = typeof InstallAnalysisSchema.Type;

/** Private fingerprints for only the files reached from installation commands. */
export const InstallInspectionSchema = Schema.Struct({
  analysis: InstallAnalysisSchema,
  files: Schema.Array(
    Schema.Struct({
      path: SourcePath,
      sha256: Schema.String,
    }),
  ).check(Schema.isMaxLength(64)),
});

export type InstallInspection = typeof InstallInspectionSchema.Type;

export const InstallImplementationComparisonSchema = Schema.Struct({
  status: Status,
  changedFiles: Schema.Array(SourcePath).check(Schema.isMaxLength(128)),
});

export type InstallImplementationComparison = typeof InstallImplementationComparisonSchema.Type;
