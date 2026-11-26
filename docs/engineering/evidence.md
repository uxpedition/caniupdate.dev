# Evidence collection and storage

This guide explains how the server collects package evidence and stores it for reuse. Evidence includes package metadata, release publication dates, archive contents, advisories, size estimates, and release notes.

The [architecture overview](overview.md) explains the wider system and request sequence. The [briefing guide](briefing.md) explains job submission and AI generation. See [meaning and limitations](../product/meaning-and-limitations.md) for what results do—and do not—mean.

## Identity, request boundary, and payloads

A **Durable Object** is a Cloudflare service with its own stored state. The server selects one with `PACKAGE_EVIDENCE.idFromName(packageName)`. Its identity is the validated package name, not the version pair. All versions of one package therefore share a `PackageEvidence` object and its SQLite storage.

The object has four internal POST paths: `/metadata`, `/publication-times`, `/measurements`, and `/briefing-evidence`. The Worker's ordinary `fetch` handler returns 404. See the [evidence client](../../server/api/package/[packageName]/compare/_internals/evidenceClient.ts), [object implementation](../../workers/evidence/index.ts), and [package-name schema](../../shared/comparison/package/package.defs.ts).

`/metadata` accepts JSON with `packageName`. The other paths also require `from` and `to`. The shared npm-name schema validates the package name. Measurement and briefing selectors are trimmed and limited to 1–256 characters. Publication dates require exact semantic versions, without tags, ranges, whitespace, or a `v` prefix.

The object rejects:

- Unsupported methods or paths: 404.
- A present content type not beginning with `application/json`: 415.
- Bodies over 16 KiB, based on declared or measured UTF-8 size: 413.
- Malformed JSON or requests that fail schema decoding: 400.

The request-capacity check happens first, so it also covers requests that later fail validation.

Effect workflows select the route, assemble responses, and load metadata. Unsupported methods or paths
return 404 before checking storage. On a supported route, an initialization failure returns 503 before
header validation or body reading. Metadata still requires durable storage and has no provider fallback.

Native URL, header, JSON, and response failures enter the request's typed error channel. The request
classifies each failure before constructing its sanitized backend response. If that final response
cannot be constructed, the error escapes rather than triggering another fallback.

The producer uses Effect data utilities for synchronous header checks and Effect workflows for body
reading and schema decoding. Content-type matching is case-insensitive and checks only the
`application/json` prefix. A missing header is accepted; an empty value is rejected. The declared
length uses JavaScript's `Number` conversion. Only a finite value greater than 16,384 is rejected.

Header checks run before the body is read. Workerd first decodes the body with `Request.text()`;
the producer then measures the UTF-8 encoding of that text. Exactly 16,384 bytes is accepted by
the size check. This is not a streaming limit or a measurement of the original wire bytes.
These body readers keep their own schemas and invalid-request messages. Their Effect workflows
map body-reading, encoding, decoding, and size-response failures to the reader's 400 response.
If constructing that final response fails, the original error escapes to the caller. Errors use JSON
`{"error":"…"}` bodies with `application/json; charset=utf-8`.

The paths return different data:

- `/metadata` returns the parsed npm package index used by the public package-metadata API and dependency resolver. The index includes published versions, distribution tags, modification time, and the latest release's deprecation notice when present. Both provider and binding responses must pass shared schemas and match the requested package. Missing bindings and storage failures have no direct-registry fallback.
- `/publication-times` returns the requested From and To releases, each with either a normalized UTC publication timestamp or an explicit unavailable state. It does not return the full registry document or the stored package-wide index. The [shared schemas](../../shared/comparison/package/publicationTimes.defs.ts) define its exact-release request and response.
- `/measurements` returns the browser-facing `PackageMeasurementsResponse`: provider and advisory comparisons, a tarball summary (`status`, reasons, URL, file count, and changelog count), bounded bundled-type evidence, and install-script findings and coverage for each version. It also compares observed install-file fingerprints. A tarball is the package's compressed archive. File inventories, hashes, link targets, and changelog bodies are removed. The Nuxt [measurements route](../../server/api/package/[packageName]/compare/measurements/index.get.ts) calls the binding; the [response types](../../shared/comparison/comparison.defs.ts) and [comparison page](../../app/components/comparison/ComparisonDetails.vue) use this compact result.
- `/briefing-evidence` returns an internal evidence packet, not the tarball object or rendered browser data. `getComparisonFacts` gives the builder full archive inventories and captured changelog text. The resulting packet is limited to 48 KiB of serialized data and 64 sources. It may include selected, bounded changelog prose, but never the file inventory. See the [packet builder](../../server/comparison/briefing/evidence/build.ts), [packer](../../server/comparison/briefing/evidence/packing.ts), and [shared packet schema](../../shared/comparison/briefing/briefing.defs.ts). [Briefing](briefing.md) covers the service and display of cited sources.

The private client uses Effect to decode requests, call the binding, decode JSON responses, and check
their identities. Its getters return Promises. Invalid comparison and publication-date requests fail
before binding selection. Metadata input validation also runs before binding selection, but its schema
error remains distinct from the later sanitized service errors.

Missing bindings, transport failures, upstream non-2xx responses, and malformed responses become a
sanitized `PackageEvidenceClientError`. Existing client errors retain their category and upstream status.
Unexpected binding or response faults are transport failures for comparison requests and protocol
failures for metadata. The public measurements handler returns a generic 503.

The public [publication-times handler](../../server/api/package/[packageName]/publication-times.get.ts)
accepts exact `from` and `to` query releases, including equal or reversed pairs. Native H3 validation
runs before binding access. Responses use `Cache-Control: no-store`; invalid input returns 400, and
service or protocol failures return a sanitized 503. The client rejects extra response fields, invalid
or noncanonical timestamps, and mismatched package or version identities.

Measurement JSON must pass the complete shared `PackageMeasurementsResponseSchema`. The client rejects
extra fields, including archive inventories. It checks package identity and exact semantic versions
against the decoded, trimmed request. Briefing identity checks use the original request selectors instead;
metadata validates but continues using the original package name for routing and response identity.
Tags and `v`-prefixed selectors do not trigger exact-version checks. Measurement types come from these
schemas and reuse existing manifest/provider contracts.

Briefing JSON must pass the bounded packet schema and package/version checks. The private client uses Effect
to check declared content length and count bytes while reading. Briefing responses have a 48 KiB limit;
publication-date responses have a 16 KiB limit. A missing content length is accepted. Measurement and
metadata bodies have no client-side byte cap; measurement inventory fields are still rejected.

The reader keeps accepted byte chunks until completion, then copies them into one final buffer for text
decoding. A failed read or invalid chunk triggers best-effort cancellation, followed by lock release.
Cancellation failures do not replace the original error. A lock-release failure takes precedence over an
earlier read or validation failure. Stream reads, cancellation, and text decoding use the Web platform APIs
with their original receivers and default decoder behavior. See [client implementation](../../server/api/package/[packageName]/compare/_internals/evidenceClient.ts)
and [failure tests](../../server/api/package/[packageName]/compare/_internals/evidenceClient.unit.ts).

## Manifest sharing and collection fan-out

A **manifest** is the registry's metadata for one package version. The collector fetches each manifest from the fixed `https://registry.npmjs.org` origin. Version/tag URL segments are encoded. These requests use no registry credentials, proxy settings, or retries.

Each successful HTTP response must decode as a `RegistryVersionManifest`. Transport, status, JSON, or schema failure becomes `RegistryRequestError`, not an unavailable measurement. Both manifests are required for a comparison. Registry requests have a five-minute timeout. See [registry transport](../../server/httpDependencies/npm/registry.ts) and [comparison facts](../../server/comparison/collect.ts).

The manifest boundary accepts `license` as a string or an object with a string `type` and an optional string `url`.
Comparison licenses preserve the string or object’s `type` exactly, without correcting license identifiers.
A declared `license` takes precedence over the legacy `licenses` array. When neither is present, the comparison
has no declared licenses. Malformed license values still fail manifest decoding.

The shared `toPackageVersion` normalizer uses synchronous Effect data utilities, without starting a runtime.
It preserves empty license text, deprecation notices and commands. Legacy `licenses` entries with an empty
`type` are omitted. Engine lists split at the first space; a bare engine name keeps an empty constraint,
and the last declaration for a repeated engine wins.

Optional peers follow the metadata's own-key order. Install commands follow `preinstall`, `install`, then
`postinstall`, regardless of their order in the manifest. Optional declaration fields remain absent when
missing; explicit JSON `null` and the order inside `exports` and `typesVersions` are preserved.

Distribution fields are collected into one newly owned result, starting with `tarball`, then `integrity`,
`unpackedSize` and `fileCount` when defined. Undefined fields remain absent, including explicitly undefined
input values. Declared zero sizes and file counts, and empty integrity text, remain present. The manifest
is not modified.

Declaration comparisons use synchronous Effect data utilities. Equality compares JSON text without
sorting keys, so changing conditional-export or `typesVersions` order remains a change. Missing values
and explicit `null` remain distinct through the declaration flags, even when both displayed values are
null. Empty strings, arrays and objects remain declared.

Module fields are selected in `type`, `main`, `module` order. Type fields are selected in `types`,
`typings`, `typesVersions` order, followed by `exports`. The type comparison includes the full export
map only when a nested object or array contains a `types` or `types@…` condition; otherwise its export
value is null. Each projection builds its own result without modifying the package metadata.

Within a request, each manifest is fetched once and shared across declarations, measurements, and release notes. The from/to manifests resolve concurrently.

- If both requested strings are exact semantic versions, OSV and Bundlephobia can start before manifests finish. Otherwise they wait and use the resolved `version` values.
- Each tarball inspection waits for its own manifest.
- For measurements, tarball, OSV, and Bundlephobia branches run concurrently. The two tarballs run concurrently, as do the two per-version bundle calls.
- Complete briefing facts also collect declarations, measurements, and GitHub release evidence concurrently.

An independent provider's unavailable result does not discard another successful side or provider result.

`getComparisonMeasurements` returns the page's compact results. Only the briefing pipeline calls `getComparisonFacts`, which keeps full inventories and changelog bodies and adds GitHub release/changelog data before packet construction.

The collector uses synchronous Effect data utilities to classify provider availability and select public
measurement fields. Each public version gets one newly owned result, retaining manifest-field order and
optional-field absence. Bundled-type evidence and install analysis are added before the compact tarball
summary. That summary keeps `status`, reasons and URL, followed by file and changelog counts. Selection
does not modify the collected facts or copy archive inventories; those remain available to the packet builder.

See [collector assembly](../../server/comparison/collect.ts), [declaration derivation](../../server/comparison/declarations/compare.ts), and [measurement derivation](../../server/comparison/measurements/compare.ts).

## Provider behavior and preservation boundaries

### npm publication dates

Publication dates use a separate full JSON request to the fixed public npm registry. The abbreviated
metadata used by package selection does not supply these dates. Scoped names are encoded once.
Requests send no credentials or caller trace headers, follow no redirects, and do not retry.

The [provider](../../server/httpDependencies/npm/publicationTimes.ts) limits the decoded response body
to 8 MiB. It checks declared length and counts streamed bytes. Its ten-second deadline includes body
reading. Failure or interruption cancels the reader and releases its lock.

The expected releases are the document's own exact-version keys in `versions`. The provider reads only
their corresponding entries in `time`, validates calendar dates, and normalizes accepted timestamps
to UTC. It does not decode or retain manifest values. Registry `created` and `modified` values and
evidence collection times are not release publication dates.

A nonempty expected set with every timestamp valid is `available`. Some valid timestamps produce a
`partial` index; none produce `unavailable`. Valid dates survive missing or malformed dates for other
releases. Transport, size, deadline, malformed-document and package-identity failures remain errors.
The private endpoint projects each requested release independently, including equal From and To versions.

### npm archive inspection

The inspector downloads only tarball URLs on the public npm HTTPS registry origin, with no user information or fragment. An invalid URL immediately returns `unavailable` without a download.

Downloads reject redirects, non-success responses, and responses without a body. Compressed data is limited to 10 MiB, checked against both `Content-Length` and the bytes read. Buffering stays within that bound.

Before inspecting any bytes, the inspector verifies integrity: that the download matches the registry's expected digest.

- Registry SRI (Subresource Integrity), when present, is authoritative. Supported algorithms are tried in order: SHA-512, SHA-384, SHA-256. A token must match.
- Malformed or unsupported SRI, or a mismatch, never falls back to SHA-1.
- SHA-1 is used only when SRI is absent and the registry shasum is a valid 40-hex digest.

Download and gzip/tar processing have a 10-second end-to-end deadline. The decompressed archive is limited to 32 MiB, checked at gunzip creation and while reading output. Compressed input uses 64 KiB chunks. A one-chunk output queue slows decompression when the reader falls behind.

A complete archive must have valid tar structure and trailer. Bad gzip/tar data, checksums, truncated entries/archives, exceeded limits, timeout, or download errors return `unavailable` with empty inventory/changelog lists.

External Effect interruption is different: cleanup runs, then the interrupted exit propagates. It returns neither an unavailable tarball nor a usable comparison. The timeout's abort signal reaches the download and stream reader. On failure or interruption, stream/parser tasks are stopped and joined. See the [archive workflow](../../server/httpDependencies/npm/tarball.ts) and [stream lifecycle](../../server/httpDependencies/npm/tarballStreaming.ts).

Download and streaming adapters convert caught failures to `Error` before passing them to Effect's error channel. Existing Error objects keep their identity. Other rejected values are kept in `.cause`, with message `Tarball inspection failed`. The unavailable-result fallback does not expose those raw values. Interruption remains separate from typed failure.

Downloads and entry reads use small native-`await` adapters inside the Effect workflow. They preserve platform object identity and avoid extra reads of a Promise's `then` property. See [download lifetime](../../server/httpDependencies/npm/tarballDownload.ts) and [entry validation](../../server/httpDependencies/npm/tarballEntries.ts).

Reader cancellation completes before lock release. If cancellation fails, its error takes precedence over a read failure and lock release is skipped. A failed entry-body operation closes its iterator before reporting the original error; rejection from `next()` does not close it.

Archive entries must meet all these rules:

- Types: file, directory, hard link, or symlink only.
- Paths: unique, under one consistent top-level directory: `package` or the manifest's unscoped package basename (for example, `is-number` for `@types/is-number`). The directory is removed from inventory paths. Paths are at most 4,096 characters, with no empty, `.` or `..` component, control character, DEL, or backslash. Mixed roots and unrelated directory names are rejected.
- Link targets: at most 4,096 characters, non-absolute, and resolving inside the root. Hard links resolve from the archive root; symlinks from their containing directory. Links are recorded, never followed.
- Entry sizes: nonnegative safe integers, no larger than 32 MiB. Non-file entries must have zero size.
- Entry count: at most 10,000.

Package scripts are never executed. Regular-file contents are hashed with SHA-256. The path-sorted inventory records type, size, digest, and any link target.

Shipped changelogs are captured only from file basenames `changelog`, `changes`, or `history`, with no extension or `.md`, `.markdown`, `.txt`, or `.rst`. Each capture is limited to 256 KiB; all captures together to 1 MiB. The full entry is still consumed and hashed.

Truncated text is kept with `truncated: true`; invalid UTF-8 text is omitted. Either adds a reason and makes an otherwise successful inventory `partial`, without discarding it. With no such reasons, it is `available`. Structural or integrity failure is always `unavailable`, never a partial inventory.

Coverage includes [archive tests](../../server/httpDependencies/npm/tarball.unit.ts), [stream lifecycle tests](../../server/httpDependencies/npm/tarballStreaming.unit.ts), and a [workerd parser smoke test](../../workers/evidence/tarballStreaming.workerd.unit.ts).

For unpacked size, the comparison uses a valid nonnegative registry `dist.unpackedSize` first. Otherwise it sums regular-file sizes from an available/partial inventory. If inspection is unavailable, that fallback size is unavailable too. This measures the package archive, not an application bundle.

Size calculations use synchronous Effect data composition, without starting a runtime. A declared zero
takes precedence over archive totals. Missing measurements keep null values and ordered reasons, not zero
deltas. A zero baseline can have a byte delta but no percentage change. Bundle estimates remain independent
of archive availability; builds that omit dependencies keep their values but have no delta or percentage.

Bundled-type evidence reuses the inspected inventory without another download. The [matcher](../../server/comparison/measurements/bundledTypes.ts) checks concrete JavaScript export targets, or `main` and `module` when `exports` is absent. It requires regular files at both the target and its adjacent declaration: `.js` → `.d.ts`, `.mjs` → `.d.mts`, or `.cjs` → `.d.cts`. It skips wildcard routes, type-only branches, and links. Conditional and fallback branches remain hints; this is not a TypeScript resolver or a full export-coverage check.

The matcher uses synchronous Effect data utilities and composes directly into the collector's measured-version projection. It creates no Effect runtime and performs no provider requests. A declared `exports` value, including `null` or an empty map, prevents the `main` and `module` fallback.

Each version’s [bundled-type result](../../shared/comparison/evidence/types.defs.ts) contains only inspection status and a unique matched-target count, bounded to 10,000. Available and partial inventories can supply matches; unavailable inspection has a null count. Zero matches do not establish that types are absent. The browser accepts these hints only for the exact displayed package and version pair. Declared-type ticks take precedence; archive matches keep a question-mark badge and take precedence over external `@types` hints.

The measurements response contains archive summaries, bundled-type counts, and bounded install-script findings. Full inventories and per-file hashes stay internal. Selected changelog paths may appear as briefing source labels; bounded excerpts may reach the browser when cited. The [changelog source builder](../../server/comparison/briefing/evidence/changelog.ts), [briefing source selection](../../server/comparison/briefing/evidence/build.ts), and [source panel](../../app/components/comparison/EvidencePanel.vue) preserve and display those fields.

### Install-script analysis

The [analyzer](../../server/comparison/installScripts/analyze.ts) starts from `preinstall`, `install`, and `postinstall` in the published manifest. It follows supported literal Node commands, package-local `npm run` references, and literal JavaScript imports or `require` calls. A root `binding.gyp` also records npm's implicit native build when neither `preinstall` nor `install` is declared.

Literal imports can use relative paths, the package's own name, or private `#` aliases. The [resolver](../../server/comparison/installScripts/resolve.ts) reads captured `package.json` files and follows [Node's package mappings](https://nodejs.org/api/packages.html#self-referencing-a-package-using-its-name). It uses the nearest package scope, exact entries before matching patterns, and the first matching condition in declaration order. Conditions use Node defaults and the call's `import` or `require` mode; custom runtime flags are not evaluated. CommonJS directory imports can use a local `main` entry or index file.

Resolution stays inside the inspected archive and excludes dependency directories and linked files. A private alias pointing to another package records that dependency without following it. Missing metadata, blocked mappings, and unresolved files leave explicit coverage gaps. Import resolution has an 8,192-step work budget and a 32-level condition limit.

Acorn parses JavaScript without executing it. Binding and scope checks distinguish known Node APIs from shadowed names. Findings describe network requests, other programs, file access, environment reads, runtime-created code, and native builds. They are code patterns, not proof that a branch or function runs during installation. The analyzer does not evaluate application logic or inspect dependencies.

Analysis is a cold Effect computation: each run owns its traversal state, caches, and work budgets. Resolver helpers share that run's manifest cache and resolution budget. Shell syntax, parser failures, and resolution limits use typed failure handling to preserve incomplete coverage.

The supported shell separators are `&&`, `||` and `;`. An unquoted line break is unsupported and leaves coverage incomplete. A line break inside a quoted argument remains literal text.

Pure classification and ordering use Effect data utilities. Acorn's synchronous visitor is the only native execution adapter; it runs composed visitors without retaining the walker's reused ancestor array.

Archive inspection temporarily captures complete UTF-8 source files: at most 128 files, 256 KiB per file, and 2 MiB in total. It selects `.js`, `.cjs`, `.mjs`, `.json`, and `.gyp` regular files; only files reached from an install command are analyzed. Full source and syntax trees are discarded after inspection.

Each archive owns an Effect reference for source-capture reservations. Entry collection, source decoding, and analysis compose in the inspection workflow. The Promise adapter passes through cancellation, and failed or interrupted inspections destroy the parser and join outstanding entry tasks.

Each result keeps at most 64 reached-file fingerprints, 64 findings, 64 uninspected package names, and 32 other coverage reasons. Imports from the same package share one package entry, even when their subpaths differ. A finding has a package-relative path, line numbers, and an excerpt of at most 600 characters. Command expansion, import tracing, and syntax-tree traversal also have work limits. Unsupported shell syntax, external modules, computed imports, parsing failures, missing files, and reached limits make coverage incomplete rather than silently meaning “nothing found.” Install coverage is separate from archive-inventory coverage.

The browser receives findings and coverage, not fingerprints. Source links point to the exact package version and line on npmx.dev. A comparison reports changed contents only for paths whose fingerprints were observed on both sides. It does not treat an untraced file as missing or claim that matching observed files prove the installation is unchanged.

The install-script display derives counts, command changes, finding groups, and source links with pure Effect data utilities. Vue owns reactive state; derived measurements are used only when their package and versions match the displayed declarations.

### OSV advisories

OSV supplies security advisories. The collector sends one `/v1/querybatch` request for both resolved versions, then fetches details once per unique advisory ID across the pair. At most five detail requests run concurrently.

Each HTTP call has a five-second timeout. One 30-second deadline covers the batch and all details. There are no retries or follow-up pagination requests.

The query, detail-ID selection, and per-version projections use synchronous Effect data utilities inside
the existing collection workflow. Detail IDs keep their first-seen order across batch results. Each side
deduplicates its own matches without changing the other side's membership.

Optional detail fields stay absent when omitted; empty strings and arrays remain present. Affected
ranges include only entries for the requested npm package and are not interpreted as upgrade advice.

Results preserve the difference between no findings and missing evidence:

- A batch failure, including bad HTTP or schema data, makes both sides `unavailable` with `count: null`, not zero.
- A missing batch result makes only that side unavailable. A present empty result is `available` with count zero.
- A nonempty `next_page_token` makes that side `partial`, keeping IDs already returned. An empty token does not.
- A failed or mismatched detail keeps its ID with `detailsStatus: unavailable` and makes that side partial. A clean opposite side stays intact.
- Details with a present `withdrawn` field are omitted, including an empty string.
- If the overall 30-second deadline expires, both sides become unavailable, even if some details finished.

Partial/unavailable OSV results are not saved in the mutable cache. See [OSV collection](../../server/comparison/measurements/vulnerabilities.ts), [OSV transport](../../server/httpDependencies/osv/client.ts), and [branch tests](../../server/comparison/measurements/vulnerabilities.unit.ts).

Comparison groups use synchronous Effect data utilities without starting a runtime. IDs and aliases join
transitively, including aliases shared through another record. Related records are not identities. Missing
details do not remove an ID or prevent another record's known alias from matching it.

The comparison sorts only its newly built group lists in place, avoiding extra copies. Caller-owned
advisory lists and records remain unchanged.

Group IDs and aliases are unique and sorted by string value. Records within each side and the groups
themselves use locale ordering by ID. Duplicate records remain in their side's list. A group observed on
both sides remains a match under incomplete coverage. A one-sided match stays uncertain unless both sides
have complete coverage; missing evidence does not prove introduction or resolution. See
[comparison logic](../../server/comparison/measurements/compare.ts) and
[result limitations](../product/meaning-and-limitations.md).

### Bundlephobia

Bundlephobia supplies bundle-size estimates. Each resolved version is requested separately, with both requests running concurrently. Each request and its response decoding share a 30-second deadline. There are no retries.

Network, status, or decoding failure makes that side `unavailable`, with `size` and `gzip` null. So does a response with the wrong package name/version. The other side is kept. Successful results record the provider retrieval time using the Effect clock and can be cached.

If either successful build reports ignored missing dependencies, the size comparison is partial/non-comparable. Those estimates are not treated as like-for-like.

See [Bundlephobia transport](../../server/httpDependencies/bundlephobia/client.ts), [per-version collector](../../server/comparison/measurements/bundleSize.ts), [comparison logic](../../server/comparison/measurements/compare.ts), and [tests](../../server/comparison/measurements/bundleSize.unit.ts).

### GitHub release and changelog evidence

GitHub is used for complete briefing facts, not browser measurements. Both manifests' optional npm repository metadata must point to the same supported GitHub repository and directory. Unsupported hosts/types, malformed metadata, unsafe directories, or mismatched repositories/directories return unavailable release evidence without GitHub calls.

Repository normalization uses synchronous Effect results and reusable schema and string operators.
It accepts repository strings or objects with a URL, optional type, and optional package directory.
GitHub shorthand and supported Git URLs resolve to lowercase owner and repository names. A trailing
lowercase `.git` is removed; an uppercase `.GIT` remains part of the repository name. A username without
a password is accepted, but passwords, query strings, fragments, and nonempty parsed ports are rejected.

Directory checks reject ASCII controls, traversal, empty path segments, backslashes, URL escapes,
query markers, and fragments. An empty directory denotes the repository root. Both manifests are
normalized in source-then-target order before selecting a failure: source, target, repository mismatch,
then directory mismatch. These checks finish before any GitHub request.

An unsafe fallback ref (a commit or tag reference) prevents its Contents lookup. The release listing may still be needed to discover that ref. An optional GitHub token is sent as a bearer token. Redirects are not followed. Each API request has a five-second timeout and a 1 MiB response-body limit.

Release listings request 100 releases per page, up to 10 pages. A failed first page fails the listing. A later failure or reaching the cap keeps collected releases but marks pagination incomplete.

The collector keeps non-draft semantic-version tags in `(from, to]`: after `from`, through and including `to`. Prereleases are included. Monorepos require package-specific tags. Missing release prose or no matching tags adds a partial-evidence reason.

Tag matching and release projection use synchronous Effect data utilities without starting another runtime.
Tags may have the exact package-name prefix and one lowercase `v`; monorepos require the package-name prefix.
Results are sorted by ascending semantic-version precedence. Ties keep their listing order, including duplicate
versions and build-metadata variants. Sorting changes only the newly built result, not the provider's release list.
Names stay nullable. Missing bodies become empty strings; whitespace-only bodies are retained but count as
missing notes. Reasons keep pagination, no-match, then missing-notes order.

Changelog lookup uses these rules:

- A valid 40-hex npm `gitHead` pins the commit. Lookup starts alongside the release listing and does not wait for it.
- Without `gitHead`, fallback needs a complete release listing and one safe, unambiguous tag for the exact target version. In a monorepo, package-specific tags take precedence over repository-wide tags. Ambiguous package-specific tags do not fall back to a bare tag. A repository-wide monorepo tag must prove the package name/version from `package.json` at that same ref.
- At the chosen ref, one Contents API request lists the repository/package directory; this lookup is not paginated. Synchronous Effect selection accepts only files whose path exactly matches that directory and name. It uses the configured changelog/changes/history name and extension priority, keeps the first file when priorities tie, then fetches its body at that ref.

Fallback ref checks use reusable Effect schemas and string operators. The limit is 512 UTF-16 code
units, not bytes or Unicode characters. Controls, whitespace, unsafe Git/URL characters, traversal,
empty or dot path segments, reflog syntax, and a trailing dot prevent the lookup.

Release/changelog failures do not discard npm, OSV, bundle, or archive results. Release-note status is:

- `available`: no reasons remain.
- `partial`: at least one source exists, but a reason remains.
- `unavailable`: neither listing nor changelog yielded evidence.

A successful but empty/unmatched listing can be partial. A failed listing with a usable pinned changelog is also partial. See [release-note policy](../../server/comparison/evidence/releaseNotes.ts), [GitHub transport and page bounds](../../server/httpDependencies/github/client.ts), and [release-note branch tests](../../server/comparison/evidence/releaseNotes.unit.ts).

## Cache keys, coalescing, expiry, and storage failures

The [cache lifetime decision](adrs/evidence-cache-lifetimes.md) explains the freshness/reuse tradeoff. A time-to-live (TTL) controls expiry, not total storage size.

The object supplies cache and capacity-check services to the collector; the collector has no process-global cache. Comparison evidence keys are SHA-256 digests of JSON-serialized scope inputs. Metadata and publication-date indexes use separate versioned keys containing the package name. Each package object's SQLite cache reuses that package's provider results and archive inspections across users and frontend instances.

The collector reuses fixed schema guards, cacheability checks, and read-only cache options within each module.
Each lookup still owns its Effect context, diagnostic observer, and request-specific work. Archive URL checks
also reuse their fixed operators, while parsing each input lazily. Reuse changes neither accepted URLs nor
cache keys, expiry, or stored values; public projections and failure objects keep their existing ownership.

| Evidence              | Key inputs                                                                                                                                                      | Expiry and write rule                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| npm metadata index    | `package-metadata-v1`, package name                                                                                                                             | 1,800,000 ms (30 minutes); schema-valid matching package only         |
| npm publication dates | `package-publication-times-v1`, package name                                                                                                                    | 1,800,000 ms (30 minutes); matching complete `available` indexes only |
| npm manifest          | `comparison-evidence-v1`, package name, requested version/tag                                                                                                   | 300,000 ms; every schema-valid manifest                               |
| OSV pair              | `comparison-evidence-v1`, package name, resolved from/to versions                                                                                               | 300,000 ms; only when both sides are `available`                      |
| Bundlephobia version  | `comparison-evidence-v1`, package name, resolved version                                                                                                        | 300,000 ms; only `available`                                          |
| GitHub release notes  | `comparison-evidence-v1`, package name and both full resolved manifests                                                                                         | 300,000 ms; only `available`                                          |
| Inspected archive     | `archive-inspector-v4-install-analysis-v5`, package name, declared scripts, and integrity policy (exact SRI string when present, otherwise SHA-1 shasum policy) | No expiry; `available` and `partial` only                             |

Mutable comparison evidence expires after five minutes; metadata and publication-date indexes expire after thirty minutes. Expired entries are deleted on cache access. Errors and non-cacheable partial/unavailable results are not saved. Later explicit requests can retry failed refreshes.

Archive keys follow verified content identity, package identity, and declared scripts, not a version or tarball URL. Package identity constrains the accepted archive root. Matching integrity policies and scripts within a package can share a successful/partial inspection; the returned value gets the caller's manifest URL. Failed inspections are retried. SRI and SHA-1 policies cannot collide. A changed inspector revision creates a new key for changed inspection rules.

Archive cache revisions do not invalidate stored AI briefings. Briefings remain tied to the evidence packet used to generate them; fresh measurements can contain evidence that a stored briefing does not describe.

This reduces duplicate evidence work. It is not a fixed spending cap, a lifetime inference limit per version pair, or a replacement for external provider budgets. It does not share data across package objects.

Complete measurement responses and briefing packets are not cached. They are assembled from component caches. **Coalescing** means callers share matching work already in progress:

- Effect keeps one pending collection per identical `(path, decoded request)` and removes only that collection after success or failure.
- The SQLite cache shares loads by evidence key.
- Collector branches share request-local manifest effects.
- Metadata and publication-date requests share in-flight SQLite loads by their separate package keys. Different release pairs share one pending publication index. Only cache misses take a collection permit; publication dates use a separate limit from other evidence.

Versions with matching archive content can share inspection within one package object. Unrelated request paths remain separate.

The [package object](../../workers/evidence/index.ts) and cache own mutable Effect maps. Completion checks
reference identity before removing an entry, so older work cannot remove a later owner.
The [collection lifecycle](../../workers/evidence/_internals/collectionLifecycle.ts) links each requesting
operation to the shared collection's independent trace root, including failed collections.

Optional SSR reads use fresh, committed SQLite records only. They do not join an in-flight load, refresh an expired
entry, or take a response-collection permit. Missing or expired inputs return no payload; corrupt data remains a
storage failure. The browser can make the normal collection request after hydration.

The SQLite lookup uses Effect to select an existing pending load before running cleanup or reading rows.
Each caller joining that load checks the shared value with its own schema before reporting `coalesced`.
Hits also validate before reporting `hit`. A false predicate is corruption; a thrown predicate keeps its
original failure. Fresh loader results are not checked again by the cache's hit predicate.

A miss reports its decision before invoking the loader. The loader starts synchronously, before its
Promise is installed in the pending map. A loader or diagnostic observer that calls the cache again
synchronously can therefore start another miss. Completion removes only its own pending Promise, even
if another load has replaced the entry. Failed loads release their entries so later requests can retry.
Native `await` consumes each caller Promise without reading an own `then` accessor on a same-realm
native Promise. Its fulfilled value enters Effect by reference, without resolving the value again
before cacheability or writes. Population, pending cleanup, and public completion keep their separate
native Promise resolution stages. Hit completion begins before `load` returns, without an extra await.

Only the initiating caller's cacheability and TTL options control writes. A non-cacheable value is
returned without storage; a failing cacheability check or write rejects the load. Diagnostic observer
access and call failures cannot change values, failures, or whether the loader runs.

SQLite uses the [declared `evidence_records` and `evidence_chunks` tables](../../shared/db/evidenceSchema.ts). Drizzle is the typed database layer. The cache builds its client from the full real Durable Object `ctx.storage`. Synchronous `get`/`all`/`run` queries and Drizzle transactions preserve `transactionSync` boundaries for replacement, deletion, and cleanup.

The evidence schema has its own committed DO migration history. It is bundled into the Worker and applied synchronously by Drizzle when the cache is constructed. Only the initial bootstrap is safe to repeat: it preserves existing tables/data while adopting `__drizzle_migrations`. Later migrations are strict. There is no handwritten constructor DDL or DO reset. Wrangler's D1 history stays separate.

Metadata and payload rows are replaced together in one synchronous transaction. Chunk generation uses
synchronous Effect data utilities. It slices JSON into at most 43,690 UTF-16 units per chunk, moving the
boundary back one unit when it would split a surrogate pair. Each chunk stays within 128 KiB of UTF-8 data;
ASCII text uses the same slice width rather than filling the byte limit.

Before interpreting a stored record, an Effect schema checks that its chunk count is a positive safe
integer, its byte length is a nonnegative safe integer, and its expiry is null or a signed safe integer.
This check adds no relationship between those fields. A null expiry means an archive has no expiry.
Cleanup deletes expired records and chunks together.

Persistence sequencing and failure classification use synchronous Effect workflows. Drizzle's transaction
callback runs each workflow to completion before returning; it cannot suspend. Cleanup keeps its key
selection as a SQL subquery, without reading those keys into JavaScript.

Writes serialize with native `JSON.stringify` before splitting chunks, computing expiry, measuring bytes,
or starting a transaction. A root value that serializes to `undefined` is a serialization failure. A null
TTL skips the clock; other TTL values add to the current Effect-clock timestamp without changing coercion.
Clock failures remain separate from serialization and SQL failures.

Replacement deletes old chunks, deletes the record, inserts new metadata, then inserts chunks in order.
Deletion and cleanup also remove chunks before records. A failed statement rolls back the whole
transaction, retaining the previous record and chunks. Existing storage and corruption errors keep their
identity; other SQL or serialization failures retain their original cause inside the storage error.

Unexpired records are reconstructed synchronously with Effect. Reads check chunk count first, then every
chunk's index and string payload in order, then the joined text's UTF-8 byte length. Missing positions
and non-string payloads are corruption, not values to skip or coerce. Empty chunks remain valid.

Native JSON parsing preserves its original value categories and syntax-error cause. The generic cache
does not apply a provider schema during parsing; each caller validates the resulting value with its own
schema before accepting a hit. Corruption fails the lookup without calling the loader.

Storage failures are not cache misses:

- The DO constructor remembers table/index initialization failure. Valid object paths then return 503 `Evidence storage unavailable`, with no uncached fallback.
- SQL cleanup/read/delete/write or serialization failures become `EvidenceStorageError`.
- Invalid metadata, missing/out-of-order chunks, wrong byte length, invalid JSON, or provider-schema failure become `EvidenceStorageCorruptionError`.

These errors reject collection. They do not silently refresh data or return partial results. A failed write also prevents the request from returning the newly collected value. All non-capacity backend failures are exposed only as generic 503 `Evidence service unavailable`.

See [SQLite implementation](../../workers/evidence/store.ts), [error types](../../server/comparison/evidence/errors.ts), [cache storage tests](../../workers/evidence/store.workerd.unit.ts), and [cache policy tests](../../server/comparison/collect.unit.ts).

## Admission, deadlines, and disconnect behavior

Capacity checks reject excess work immediately rather than queueing callers:

- Up to 16 active incoming evidence object requests, including body read/validation. Publication-date requests have a separate limit of 16. Excess requests return 503 with `Retry-After: 1`.
- Up to 2 active distinct evidence response collections, including metadata cache misses. Publication-date cache misses have a separate limit of 2. Identical in-flight requests share work before taking a permit. Saturation returns the same temporary 503.
- Up to 2 active archive inspections. Cache hits need no permit; safe-URL cache misses do. Capacity failure propagates through the cache bridge as temporary 503 with `Retry-After: 1`.

These module-level limits apply within a Worker isolate, not per package or across the fleet. Permits are released on success, typed failure, defect, or Effect interruption. Other backend failures return generic 503 without the capacity retry header. See [admission implementation](../../workers/evidence/admission.ts) and [permit tests](../../workers/evidence/admission.unit.ts).

There is no deadline for the whole evidence request. Child deadlines are:

| Work                                    | Deadline               |
| --------------------------------------- | ---------------------- |
| npm manifest request                    | 5 minutes              |
| Tarball download and inspection         | 10 seconds             |
| Each Bundlephobia request               | 30 seconds             |
| Each OSV request / whole OSV collection | 5 seconds / 30 seconds |
| Each GitHub request                     | 5 seconds              |

Neither the object handler nor binding client connects the caller's disconnect signal to a collection-wide interruption. The explicit abort path is the tarball's own timeout/interruption signal.

Provider deadlines and archive cleanup are defined. Cancellation of evidence work after a browser disconnect is not; these handlers do not specify that runtime behavior. The binding client cancels unread upstream bodies after non-2xx or protocol-size rejection, not as a caller-disconnect policy.

## Outcome diagnostics

Diagnostics report outcomes without changing them. A refusing capacity check emits `evidence.admission.refused` with `operation` `request`, `collection`, or `archive`, `outcome` `failure`, and `reason` `capacity`. The existing checks still own permits, 503 messages, and `Retry-After: 1`.

The evidence Worker exports as `can-i-update-evidence` only when its private `OTEL_EXPORTER_OTLP_ENDPOINT` is set. `OTEL_EXPORTER_OTLP_HEADERS` also stays in that Worker's configuration. The [public operation helper](../../server/api/package/[packageName]/compare/_internals/telemetry.ts) sends only a formatted `traceparent` to the private evidence binding. External npm, OSV, Bundlephobia, archive, and GitHub requests receive no caller tracing headers.

Every handled object request emits one `evidence.request.completed`, including malformed input and capacity/storage refusals. It records a fixed outcome/reason, HTTP status class, and decimal-string duration.

A **span** describes one timed operation; a trace links related spans. The request span follows a validated incoming `traceparent`. Missing or malformed context starts a new root without changing the response.

Shared in-flight work has an independent `evidence.collection` root, not the first caller as parent. Initiators and joiners link to it, including failed work, through `linkedTraceId` / `linkedSpanId` and OTLP span links. A join emits `evidence.cache.decision` with `operation` `collection`, `outcome` `joined`, and `relationship` `shared-collection`. This descriptor is temporary and never saved. Joining changes neither evidence values nor provider work.

Component caches report fixed provider names and `hit`, `miss`, or `coalesced` once per logical lookup, not per SQL row. A lookup that fails before deciding emits no decision.

The [cache bridge](../../server/comparison/evidence/cacheLookup.ts) runs loaders in the caller's Effect context, so provider logs/spans reach the same runtime. Without a cache, the provider runs directly. [Archive ownership](../../server/comparison/evidence/tarball.ts) keeps integrity, capacity checks, and immutable reuse separate from assembly.

Provider `evidence.collection.completed` records summarize degraded states: all sides unavailable means `unavailable`; any other degradation means `partial`. Fully available sides emit no degradation. OSV, bundle, tarball, and release-note summaries are separate from request-wide collection failures.

Collection `success` means facts were assembled. It does not mean every provider was complete or that an update is safe.

The cache bridge reports observed storage errors as `evidence.storage.failed`, using fixed initialize/read/write/delete/serialize/corruption reasons. Expired-row cleanup counts as delete. Corruption remains failure, never a miss.

Evidence failures are recognized by their original error classes, not by a copied tag on another object. Recognized errors retain their identity. Other failures retain their original cause inside a collection or cache error. Effect predicates and matchers select fixed diagnostic reasons without exposing causes, stored rows or provider responses.

Diagnostics exclude SQL, rows, keys, hashes, inventories, evidence, provider prose, and requested selectors. Observer exceptions cannot replace fresh, cached, or shared values/errors, or poison shared work.

## Behavior references

The related test suites are:

- Manifests, cache keys, and provider scheduling: [collect.unit.ts](../../server/comparison/collect.unit.ts).
- Provider outcomes: [bundleSize.unit.ts](../../server/comparison/measurements/bundleSize.unit.ts), [vulnerabilities.unit.ts](../../server/comparison/measurements/vulnerabilities.unit.ts), and [releaseNotes.unit.ts](../../server/comparison/evidence/releaseNotes.unit.ts).
- Archive validation and limits: [tarball.unit.ts](../../server/httpDependencies/npm/tarball.unit.ts) and [tarballStreaming.unit.ts](../../server/httpDependencies/npm/tarballStreaming.unit.ts).
- Binding and install-script coverage: [analyze.unit.ts](../../server/comparison/installScripts/analyze.unit.ts).
