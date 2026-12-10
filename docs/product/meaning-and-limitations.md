# Product meaning and limitations

## What the product is for

**Can I update? helps you notice important changes between two versions of one public npm package.**

It compares packages, not your project. It shows facts to help you review an update; it does not approve the update or give it a safety score.

## Start a comparison

The homepage leads with package search, **From version**, **To version** and **Compare versions**. A compact **What gets compared?** disclosure explains the evidence and its limits. It is part of the initial HTML.

After submission, the form stays filled in and moves into the site header. Editing it does not change the displayed facts until another comparison opens. Comparing a release with itself is valid, including two selectors that resolve to the same release.

## Read the comparison at a glance

Read the overview first, followed by supplementary **AI migration notes**, **Quick comparison**, and **Evidence & details**. The overview highlights three categories:

- **Dependencies:** Changes to the required and optional dependencies listed by the package.
- **Gzip estimate:** Changes to Bundlephobia's estimate of the compressed bundle size for the package on its own.
- **Security:** Known security issues that OSV, an advisory database, matches to the selected versions.

When the stated Node.js requirement changes, the overview leads with what the target release requires and explains what the other release declared. Follow **Node ranges** beside the target release’s Node.js requirement to the published values in Quick comparison. If the minimum rises, people using older Node.js versions may need to upgrade. Not everyone will.

Quick comparison shows facts for both releases. Expand the relevant rows under Evidence & details for declarations, lists, source excerpts and inspection coverage.

The page header names the package and exact From and To releases. The overview adds factual values for each side, not an AI-generated summary. When measurements are missing, it says so rather than treating them as unchanged.

Open **Sources & collection times** for links to each package version on npmx.dev, available Bundlephobia estimates, and matched advisory records. Package declarations are still collected from the npm registry. Collection times appear only when the evidence supplies them. An advisory's modification date is not the time we collected it.

The overview and its source links are included in the initial HTML. A cold comparison can contain declarations before measurements are available; it does not wait for AI notes to explain those declarations.

## Where evidence comes from and how current it is

The [About page](../../app/pages/about.vue) explains these sources and limits publicly:

- **npm:** Published metadata supplies package declarations. Package archives supply file sizes and shipped changelogs. Neither proves application behavior.
- **GitHub:** Release notes and changelogs supply maintainer descriptions for AI notes when the collector can identify a supported repository and matching versions.
- **OSV:** Advisory matches describe known issues for the selected package versions, not the security of a user's project.
- **Bundlephobia:** Bundle and gzip estimates describe the package on its own, not inside an application.

Sources can fail or return incomplete evidence. Collection limits can also leave gaps. Other evidence can remain available when one source is missing. A missing result does not mean nothing changed or an issue was fixed.

A collection or retrieval date describes when evidence was fetched. A release date describes publication, not the latest check. Some evidence is cached, and upstream sources can lag or change. Reopening a comparison does not guarantee every source is current.

The **Release date** row in Quick comparison shows when each exact version was published. Dates load separately in the browser without delaying the comparison. If a date is unavailable, for example because deps.dev has not indexed a new release yet, the row shows **N/A** rather than a collection date. See the [publication-time source and limits](../engineering/evidence.md#npm-publication-dates).

AI notes can be reused when the collected evidence matches. They are not a new independent check each time the page opens. See [evidence collection and cache rules](../engineering/evidence.md#cache-keys-coalescing-expiry-and-storage-failures) and [briefing identity](../engineering/briefing.md#evidence-identity-and-private-submission) for implementation details.

## What AI adds

AI notes add context. You can still use the factual comparison when the notes are unavailable.

AI can:

- Explain a finding shown in the header.
- Highlight important details from collected release notes or other supplied evidence.
- Explain what a fact might mean, such as how a changed import path could affect users.

AI must use only the collected evidence and cite the relevant data or source. It must not add package facts from its general knowledge.

A maintainer's statement, an AI interpretation, and a directly measured fact are different kinds of evidence. The notes should make that difference clear.

These are the rules for generating notes, not a guarantee that every explanation is correct.

## What the results establish

### Node requirements and dependencies

A changed Node requirement means the package lists a different supported range. It does not tell us your Node version or prove how the package behaves outside that range.

A dependency change means a listed requirement changed. It does not tell us which dependency versions your project will install.

Changed dependency links compare the lowest published release matching each declared range. Opening a dependency list does not look up those releases; activating a link does. You can copy the link or open it in another tab.

The published-version list can be cached for thirty minutes. A range with no matching release is different from a temporary metadata failure; the resolver reports those separately. These links do not predict the versions a package manager or lockfile will select.

### Bundle estimates

A bundle estimate compares the package on its own, not inside your application. It cannot prove that your application will exceed a size limit. Incomplete builds cannot be compared.

### Security advisories

An advisory difference means OSV found different matches for the two versions. This is not an independent security review or a scan of your project.

Expand **Security advisories** to see a table for each version. Each match links to its specific OSV record and includes a summary when available. The tables show coverage separately: no known matches with complete coverage is different from missing or incomplete results. Matches remain linked even when their details could not be retrieved.

The summary above the tables groups matches found only in the From version, only in the To version, or in both. Open a nonzero count to see which advisories it includes. Records identified as the same issue count once in this summary. If coverage is incomplete, one-sided matches are labelled **unconfirmed** instead. Confirmed shared matches still appear, but the list may not include every shared issue.

An issue matched only to the target version does not, by itself, prove that version introduced it. **Missing or incomplete coverage cannot prove that an issue was fixed or that a package is safe.**

### Install scripts

Expand **Install scripts** to see the commands for each version and findings from the package files they use. Commands appear before file inspection finishes.

Long results scroll within each version's column. The comparison summary stays outside these scrolling areas. Focus a column to scroll it with the keyboard.

Added, removed, and changed commands have separate counts. These counts come from declared scripts, not code inspection. Code coverage is shown separately.

Findings can show network requests, other programs being started, files being read or changed, environment settings being read, and native code being built. Open **Show code** for a short excerpt, or follow the file and line link to that exact package version on npmx.dev.

Checks read published package files without running scripts. Supported commands and imports are followed within that package, including imports using its own name or a `#` shortcut. Dependencies and downloaded files are not inspected.

These are code patterns, not a record of an installation. A function or branch containing a call might never run. We cannot tell from these findings alone which files, addresses, or settings will be used, or what their final values will be.

**Not checked** shows skipped packages in one comma-separated list, with each package named once. Other gaps appear separately. Gaps include import paths calculated at runtime, unsupported commands, and files too large to inspect. Missing findings do not mean that a script does nothing or that a package is safe.

The section also checks for changed contents in files inspected in both versions, even when the command stayed the same. Matching observed files do not prove that all installation behavior stayed the same. These results inform your review; they are not a security verdict.

### Release notes, exports, and types

A release-note finding reports a relevant change described by the maintainer. The collected notes may not cover every behavior change.

An export or type declaration change means the published metadata changed. We do not fully analyze the package's API behavior or implementation.

Expand **Imports, exports & types** for exports, loading styles, and type declarations. Each version shows its declared path count and any evidence badges: ESM for ES module files, CJS for CommonJS files, and TYPES for TypeScript declarations. These badges describe evidence across the package, not which syntax works for every path.

A tick marks the strongest metadata evidence: an explicit JavaScript file extension, a `.js` target with an explicit package format, or a declared type entry. A circled question mark marks weaker indications, such as legacy JavaScript conventions or compiler-version type mappings. No badge means no indication was found, not that support is ruled out. Metadata alone does not verify published files or runtime compatibility, and nested package rules may differ.

All badges use the same readable text color. Icons and help text distinguish evidence strength; uncertain badges are not disabled controls.

Archive measurements can add a question-mark TYPES badge when a published JavaScript entry target has a matching declaration file beside it: `.js` with `.d.ts`, `.mjs` with `.d.mts`, or `.cjs` with `.d.cts`. Both must be regular files in that release’s archive. Wildcard routes and links are not expanded or followed. These matches do not verify type resolution, correctness, or coverage of every export. They reuse the archive inspection already needed for measurements; declaration rendering does not wait for them.

The browser can also check whether the corresponding public `@types` package exists. A match adds an uncertain TYPES badge and links to that package on npmx. Its existence does not establish compatibility with either compared version. An unavailable lookup adds no external-types indication. Declared bundled types and exact-release file matches take precedence over this external hint.

If the latest `@types` release is deprecated, its external TYPES badge shows a warning triangle instead. Badge help identifies that release, quotes the maintainer’s notice, and asks you to check whether the package version in that column needs external types. This warning does not establish whether older `@types` releases are suitable or whether every version of the main package includes its own types. It does not replace a declared-types tick or a matching-file question mark.

Expand the row for a change summary and a separate import-path tree for each version. Trees sit side by side on wider screens and stack on narrow screens. Hover over, focus, or tap a path to see loading syntax, target files, conditions, and types for that version. Folder-only rows group paths; they are not importable entries.

The summary uses a compact row, with counting limits in its help popover. JavaScript fields, package-level types, and compiler-version rules sit in a separate **Package details** disclosure, closed by default.

The summary counts unchanged, changed, new, and removed export declarations, not verified API additions or removals. Wildcards count as patterns rather than a list of files. Blocked entries do not count as exports. An absent or incomplete export map leaves path totals and change counts uncertain, not zero: older file-resolution rules may still allow imports.

Loading examples show syntax, not tested compatibility. Conditions and fallback targets remain in declaration order; the interface does not resolve them for your runtime. In particular, an ES module declaration alone does not establish whether `require()` works. Non-JavaScript targets need file-specific loading rules.

TypeScript type entries and compiler-version mappings describe where tools may look for types. Missing declarations do not prove that types are absent, and changed paths do not prove that the types themselves changed.

**Missing or incomplete evidence means uncertainty, not “nothing changed.”**

## Scope

The product compares two versions of one public npm package. It does not:

- Inspect your project.
- Accept private-registry credentials.
- Change your dependencies or apply migration steps.
- Guarantee compatibility.

## Implementation references

These sources define the interface and evidence limits. They do not prove that every AI explanation is correct.

- [Current header and navigation](../../app/components/comparison/ComparisonDetails.vue).
- [Result explanations and limitations](../../app/pages/[packageName]/comparisonView.ts).
- [AI evidence packet](../../server/comparison/briefing/evidence/build.ts) and [briefing instructions](../../server/comparison/briefing/prompt.ts).
