import { Data, Match, pipe, Predicate } from 'effect';

import { RegistryRequestError } from '../../httpDependencies/npm/errors';

export const EvidenceCacheError = Data.TaggedError('EvidenceCacheError')<{
  readonly cause: unknown;
}>;

/** A fresh cache-only lookup found no committed value. */
export const EvidenceCacheMiss = Data.TaggedError('EvidenceCacheMiss')<{}>;

export const EvidenceCollectionError = Data.TaggedError('EvidenceCollectionError')<{
  readonly cause: unknown;
}>;

export const EvidenceStorageError = Data.TaggedError('EvidenceStorageError')<{
  readonly operation: 'initialize' | 'read' | 'write' | 'cleanup' | 'delete' | 'serialize';
  readonly cause: unknown;
}>;

export const EvidenceStorageCorruptionError = Data.TaggedError('EvidenceStorageCorruptionError')<{
  readonly detail: string;
  readonly cause?: unknown;
}>;

export const ArchiveCapacityError = Data.TaggedError('ArchiveCapacityError')<{
  readonly capacity: number;
}>;

export const ResponseCapacityError = Data.TaggedError('ResponseCapacityError')<{
  readonly capacity: number;
}>;

export type PackageEvidenceFailure =
  | InstanceType<typeof RegistryRequestError>
  | InstanceType<typeof EvidenceCacheError>
  | InstanceType<typeof EvidenceCacheMiss>
  | InstanceType<typeof EvidenceCollectionError>
  | InstanceType<typeof EvidenceStorageError>
  | InstanceType<typeof EvidenceStorageCorruptionError>
  | InstanceType<typeof ArchiveCapacityError>
  | InstanceType<typeof ResponseCapacityError>;

// Admission is instance-based, not tag-based: raw records with counterfeit tags must still be wrapped.
// Keep the native identity checks narrow and compose their original short-circuit order below.
const isRegistryFailure = (cause: unknown): cause is InstanceType<typeof RegistryRequestError> =>
  cause instanceof RegistryRequestError;

const isCacheFailure = (cause: unknown): cause is InstanceType<typeof EvidenceCacheError> =>
  cause instanceof EvidenceCacheError;

const isCacheMiss = (cause: unknown): cause is InstanceType<typeof EvidenceCacheMiss> =>
  cause instanceof EvidenceCacheMiss;

const isCollectionFailure = (cause: unknown): cause is InstanceType<typeof EvidenceCollectionError> =>
  cause instanceof EvidenceCollectionError;

const isStorageError = (cause: unknown): cause is InstanceType<typeof EvidenceStorageError> =>
  cause instanceof EvidenceStorageError;

const isStorageCorruption = (cause: unknown): cause is InstanceType<typeof EvidenceStorageCorruptionError> =>
  cause instanceof EvidenceStorageCorruptionError;

const isArchiveCapacity = (cause: unknown): cause is InstanceType<typeof ArchiveCapacityError> =>
  cause instanceof ArchiveCapacityError;

const isResponseCapacity = (cause: unknown): cause is InstanceType<typeof ResponseCapacityError> =>
  cause instanceof ResponseCapacityError;

export const isPackageEvidenceFailure: (cause: unknown) => cause is PackageEvidenceFailure = pipe(
  Predicate.or(isRegistryFailure, isCacheFailure),
  Predicate.or(isCollectionFailure),
  Predicate.or(isCacheMiss),
  Predicate.or(isStorageError),
  Predicate.or(isStorageCorruption),
  Predicate.or(isArchiveCapacity),
  Predicate.or(isResponseCapacity),
);

export const toPackageEvidenceFailure: (cause: unknown) => PackageEvidenceFailure = Match.type<unknown>().pipe(
  Match.when(isPackageEvidenceFailure, (cause) => cause),
  Match.orElse((cause) => new EvidenceCollectionError({ cause })),
);

export const toEvidenceCacheFailure: (cause: unknown) => PackageEvidenceFailure = Match.type<unknown>().pipe(
  Match.when(isPackageEvidenceFailure, (cause) => cause),
  Match.orElse((cause) => new EvidenceCacheError({ cause })),
);

export type EvidenceStorageFailure =
  | InstanceType<typeof EvidenceStorageError>
  | InstanceType<typeof EvidenceStorageCorruptionError>;

/** Fixed telemetry reasons; raw causes, SQL, keys, and rows never leave the evidence modules. */
export type EvidenceFailureReason =
  | 'upstream'
  | 'unexpected'
  | 'capacity'
  | 'storage-initialize'
  | 'storage-read'
  | 'storage-write'
  | 'storage-delete'
  | 'storage-serialize'
  | 'storage-corrupt';

export type EvidenceStorageDiagnostic = {
  readonly operation: 'initialize' | 'read' | 'write' | 'delete' | 'serialize';
  readonly reason: EvidenceFailureReason;
};

const storageDiagnostics = {
  initialize: { operation: 'initialize', reason: 'storage-initialize' },
  read: { operation: 'read', reason: 'storage-read' },
  write: { operation: 'write', reason: 'storage-write' },
  delete: { operation: 'delete', reason: 'storage-delete' },
  // Expired-row cleanup is a delete from the caller's point of view.
  cleanup: { operation: 'delete', reason: 'storage-delete' },
  serialize: { operation: 'serialize', reason: 'storage-serialize' },
} as const satisfies Record<InstanceType<typeof EvidenceStorageError>['operation'], EvidenceStorageDiagnostic>;

export const evidenceStorageDiagnostic: (error: EvidenceStorageFailure) => EvidenceStorageDiagnostic =
  Match.type<EvidenceStorageFailure>().pipe(
    Match.when(
      (error) => Predicate.isTagged(error, 'EvidenceStorageCorruptionError'),
      (): EvidenceStorageDiagnostic => ({ operation: 'read', reason: 'storage-corrupt' }),
    ),
    Match.orElse((error) => storageDiagnostics[error.operation]),
  );

export const evidenceFailureReason: (cause: unknown) => EvidenceFailureReason = Match.type<unknown>().pipe(
  Match.when(Predicate.or(isArchiveCapacity, isResponseCapacity), () => 'capacity' as const),
  Match.when(Predicate.or(isStorageError, isStorageCorruption), (cause) => evidenceStorageDiagnostic(cause).reason),
  Match.when(isRegistryFailure, () => 'upstream' as const),
  Match.orElse(() => 'unexpected' as const),
);
