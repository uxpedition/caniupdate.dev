import { Array, Cause, Duration, Effect, MutableHashMap, Option, Predicate, Result, Struct } from 'effect';

import type {
  OsvQueryBatchResponse,
  OsvVulnerability,
  PackageAdvisory,
  PackageVulnerabilities,
} from '../../../shared/comparison/evidence/osv.defs';
import { getVulnerability, queryBatch } from '../../httpDependencies/osv/client';

const unavailable: PackageVulnerabilities = { status: 'unavailable', count: null, advisories: [] };

const COLLECTION_TIMEOUT = Duration.seconds(30);

type AvailableAdvisory = Extract<PackageAdvisory, { detailsStatus: 'available' }>;

type AdvisoryBuilder = { -readonly [Key in keyof AvailableAdvisory]: AvailableAdvisory[Key] };

type AdvisoryCoverage = {
  seen: MutableHashMap.MutableHashMap<string, true>;
  partial: boolean;
  advisories: PackageAdvisory[];
};

const ADVISORY_FIELDS = ['id', 'modified', 'published', 'summary', 'aliases', 'severity', 'references'] as const;

function toPackageAdvisory(packageName: string, detail: OsvVulnerability, url: string): AvailableAdvisory {
  // Reuse the fresh selection, preserving own omitted fields and explicitly empty values.
  const advisory: AdvisoryBuilder = Object.assign(Struct.pick(detail, ADVISORY_FIELDS), {
    url,
    detailsStatus: 'available' as const,
  });

  // Keep ranges intact rather than claiming every fixed event is an upgrade for this version.
  if (detail.affected !== undefined) {
    advisory.affected = Array.filter(
      detail.affected,
      ({ package: pkg }) => pkg.ecosystem === 'npm' && pkg.name === packageName,
    );
  }

  return advisory;
}

function toVersionVulnerabilities(
  packageName: string,
  result: OsvQueryBatchResponse['results'][number] | undefined,
  details: MutableHashMap.MutableHashMap<string, OsvVulnerability | undefined>,
): PackageVulnerabilities {
  if (result === undefined) return unavailable;

  const initial: AdvisoryCoverage = {
    seen: MutableHashMap.empty(),
    partial: Predicate.isTruthy(result.next_page_token),
    advisories: [],
  };

  const coverage = Array.reduce(result.vulns ?? [], initial, (state, { id }) => {
    if (MutableHashMap.has(state.seen, id)) return state;

    MutableHashMap.set(state.seen, id, true);
    const detail = Option.getOrUndefined(MutableHashMap.get(details, id));
    const url = `https://osv.dev/vulnerability/${encodeURIComponent(id)}`;

    if (detail === undefined || detail.id !== id) {
      state.partial = true;
      state.advisories.push({ id, url, detailsStatus: 'unavailable' });
    } else if (detail.withdrawn === undefined) {
      state.advisories.push(toPackageAdvisory(packageName, detail, url));
    }

    return state;
  });

  return {
    status: coverage.partial ? 'partial' : 'available',
    count: Array.length(coverage.advisories),
    advisories: coverage.advisories,
  };
}

/** One batch request, then one detail request per unique returned ID; no retries or pagination. */
export const getPackageVulnerabilities = Effect.fn('Osv.getPackageVulnerabilities')(
  function* (packageName: string, fromVersion: string, toVersion: string) {
    const batch = yield* queryBatch({
      queries: Array.map([fromVersion, toVersion], (version) => ({
        package: { name: packageName, ecosystem: 'npm' as const },
        version,
      })),
    }).pipe(Effect.result);

    if (Result.isFailure(batch)) return { from: unavailable, to: unavailable };

    const ids = Array.reduce(batch.success.results, MutableHashMap.empty<string, true>(), (ids, result) =>
      Array.reduce(result.vulns ?? [], ids, (ids, { id }) => MutableHashMap.set(ids, id, true)),
    );

    const entries = yield* Effect.forEach(
      MutableHashMap.keys(ids),
      (id) =>
        getVulnerability(id).pipe(
          Effect.result,
          Effect.map((detail) => [id, Result.isSuccess(detail) ? detail.success : undefined] as const),
        ),
      { concurrency: 5 },
    );

    const details = MutableHashMap.fromIterable(entries);

    return {
      from: toVersionVulnerabilities(packageName, batch.success.results[0], details),
      to: toVersionVulnerabilities(packageName, batch.success.results[1], details),
    };
  },
  Effect.timeout(COLLECTION_TIMEOUT),
  Effect.result,
  Effect.flatMap((result) => {
    if (Result.isSuccess(result)) return Effect.succeed(result.success);

    if (Cause.isTimeoutError(result.failure)) return Effect.succeed({ from: unavailable, to: unavailable });

    return Effect.failCause(result.failure);
  }),
);
