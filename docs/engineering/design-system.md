# Interface design standards

The interface compares two releases of one public npm package. Its job is to make changes and their evidence easy to read. A blue difference is not a risk rating. Missing evidence is not an unchanged value, zero matches or permission to update. See [meaning and limitations](../product/meaning-and-limitations.md).

## Foundations

[`app/assets/css/main.css`](../../app/assets/css/main.css) owns the shared theme. Use its semantic Tailwind colors rather than repeating palette values in components. The browser's color preference selects dark or light appearance. Root `light` and `dark` classes can force an appearance; there is no application theme switcher.

| Role                          | Utilities                                    | Light / dark reference values                                  |
| ----------------------------- | -------------------------------------------- | -------------------------------------------------------------- |
| Page canvas and primary text  | `bg-background`, `text-foreground`           | `#e9ebed` / `#111112`; `#222a33` / `#edf2f8`                   |
| Raised or grouped content     | `bg-card`, `bg-popover`                      | Gray-white / neutral charcoal, not pure white or a blue canvas |
| Primary action                | `bg-primary`, `text-primary-foreground`      | `#245d91` / `#93c5fd`                                          |
| Changed evidence              | `text-change`, `bg-change-surface`           | Separate role from actions, even when the blue values match    |
| Advisory or caution           | `text-warning`, `bg-warning-surface`         | Amber text and a related muted background                      |
| Request failure               | `text-destructive`, `bg-destructive-surface` | Red, distinct from advisory matches                            |
| Secondary text and separators | `text-muted-foreground`, `border-border`     | Readable supporting text and quiet grouping                    |
| Control boundary and focus    | `border-input`, `outline-ring`               | A visible control edge and contrasting blue focus              |

Do not give a zero advisory count a success color. Do not use a warning color merely because two declarations differ. Keep pending, unavailable, not declared, explicitly empty and genuinely zero results distinguishable in text as well as color.

Body text uses the existing DM Sans font pipeline. Use the system monospace stack for versions, declarations, code and the homepage headline. Keep decorative texture out of functional text. Shared radii are 6, 8, 12 and 16 px; choose a radius for a repeated purpose rather than adding arbitrary values to each panel.

Use the same type hierarchy throughout the app: an adaptive page title, 20 px section headings, 14–16 px reading text, 12 px compact table text and 11–12 px supporting evidence. The homepage's monospace title scales from 38 to 96 px. Ten-pixel badge labels are short identifiers, not a substitute for readable explanations.

Use the shared spacing rhythm rather than isolated offsets: compact frames use 12–16 px padding, related content uses smaller gaps, and major comparison sections have 48–56 px separation. Quick comparison rows are at least 72 px tall and grow for wrapped content. Do not force evidence lists or code into a fixed-height row.

Keep visible keyboard focus. Grouped controls must show focus around the whole labelled field, with an inner gap and the correct outer or interior corners. Color and opacity must not be the only indication that a control is disabled, invalid or loading. Check text, control and focus contrast in both appearances on the rendered page.

## Component boundaries

Generic controls belong in `app/components/ui/` and use the `Ui` prefix with explicit imports. They own accessible rendering, interaction and a finite style API. They do not fetch package data, interpret advisory coverage, decide comparison identities or start briefing work.

Use [Reka primitives](https://reka-ui.com/docs/guides/composition) where they provide interaction: comboboxes, listboxes, popovers, tooltips and controlled disclosures. Use native HTML for ordinary page structure, links, tables and form fields. A new component must own a repeated visual, semantic or interaction policy; renaming `main`, `header` or a Lucide icon is not enough.

App components own the wordmark, artwork and shared page composition. Comparison components own change meaning, version columns, evidence coverage, citation targets and the six-rendered-row list policy. Vue Query owns remote state; Vue owns reactive reads and local interaction state. Follow the [code conventions](../../CODE_CONVENTIONS.md#state-has-one-owner) and [Effect application model](adrs/effect-application-model.md).

### Public component APIs

Use semantic names and expose only what applies to the control:

- Separate color, appearance (`variant`), size (`sm`, `md`, `lg`) and state. An icon-only button is not a size called `icon-sm`.
- Supply loading, disabled and invalid state from its owner. A generic component must not infer them by making a request.
- Use ordinary and named slots for content. Use standard controlled models and update events; do not provide aliases for the same state.
- Pass statically imported Lucide components for icons, not strings requiring a runtime registry. Icon-only actions need an accessible name.
- Forward IDs, native attributes, ARIA and listeners to the actual relevant control. Labels, help and errors must stay associated with that control.
- Keep buttons for actions and anchors for navigation. Navigation must still support copied URLs, modifier-click and new tabs.

A component's typed `ui` map names its style parts. Apply classes in this order: base recipe, variant/size/state recipe, instance `ui` part override, then root `class` for the root only. Reuse the installed CVA and Tailwind-aware `cn` tools. Verify a conflicting override in a real browser; string order is not evidence of the rendered result.

Use semantic props before a style override. Repeated identical overrides usually indicate a missing shared variant or a misplaced responsibility. Styling must not remove the control's label, focusability, associations or interaction behavior.

### UiContainer and the site shell

[`UiContainer`](../../app/components/ui/UiContainer.vue) owns shared widths and gutters. `width="content"` is the default: at most 1040 px including 20 px side gutters, increasing to 40 px above 700 px. `width="wide"` gives the homepage and comparison navigation more room, up to 1280 px with responsive gutters. The comparison body uses the same 1280 px limit, with 32 px of top spacing on desktop. `as` defaults to `div`; use a semantic element when that container is the page's `main`. Attributes and `class` target the root, and the default slot supplies content.

Keep Node requirement ranges on one line when space allows; let them wrap naturally on narrow screens rather than forcing a new line at each alternative. The overview names Bundlephobia beside the gzip estimate label. Build completeness stays beside the measured values.

[`SiteWordmark`](../../app/components/SiteWordmark.vue) is an app-owned Home link, not a generic UI primitive. The homepage uses its larger presentation; the site header uses the compact one beside the comparison form. The footer shares container policy, keeps Privacy/About/Issues links and uses the real configured release/build identity. It wraps and scrolls naturally rather than covering content on short screens.

Keep homepage artwork decorative and outside the form's interaction layer. On narrow screens it follows the form. Below the form, featured comparisons and the always-visible **What gets compared?** section use matching monospace headings and body text sizes.

The homepage dot texture repeats across the full page, including the header, gutters and footer. Keep it separate from the illustration's clipping and fade effects.

[`SiteArticle`](../../app/components/SiteArticle.vue) composes UiContainer for About and Privacy. Its required `title` supplies the single page heading, its `intro` slot holds supporting context, and its default slot holds the article. It owns the 760 px reading width, responsive gutters, heading/body/list/link rhythm and focus styles. It does not own page metadata, legal copy or an additional generic styling API.

### UiButton

[`UiButton`](../../app/components/ui/UiButton.vue) renders a native button by default. `type` defaults to `button`; use `type="submit"` for a form. For navigation, use `to` for a Nuxt route or `href` for a native anchor. These destinations and the action-only `type` are mutually exclusive in its TypeScript contract. [NuxtLink](https://nuxt.com/docs/4.x/api/components/nuxt-link) supplies route navigation; the component does not construct destinations.

| Prop                   | Contract                                                     |
| ---------------------- | ------------------------------------------------------------ |
| `color`                | `primary` (default) or `neutral`                             |
| `variant`              | `solid` (default), `outline`, `ghost` or `link`              |
| `size`                 | `sm`, `md` (default) or `lg`                                 |
| `loading`, `disabled`  | Owner-supplied booleans; both prevent activation             |
| `icon`, `trailingIcon` | Statically imported component references                     |
| `iconOnly`             | Square control at the selected size; supply `aria-label`     |
| `ui`                   | Typed `root`, `leadingIcon`, `label`, `trailingIcon` classes |

The default slot supplies the label. `leadingIcon` and `trailingIcon` slots can replace their ordinary icon content; each receives its part's `class`. Loading replaces the leading icon with Lucide's loader and leaves the label visible. Disabled navigation retains its link role but has no destination or keyboard tab stop. IDs, ARIA, native attributes and listeners reach the rendered control.

```vue
<UiButton type="submit" :loading="isSubmitting" :disabled="!canCompare">
  Compare versions
</UiButton>
<UiButton to="/" color="neutral" variant="outline" :icon="BetweenVerticalStart" :ui="{ leadingIcon: 'text-primary' }">
  New comparison
</UiButton>
```

### UiLoadingMessage

[`UiLoadingMessage`](../../app/components/ui/UiLoadingMessage.vue) requires visible `label` text and renders a polite status with a decorative Lucide loader. Its `as` defaults to `p`; use `span` inline or a compatible Reka component when the surrounding interaction needs that element. Attributes reach that root, including pre-hydration shell markers. Typed `ui` parts are `root`, `icon` and `label`; `class` overrides only the root.

Keep this status separate from request failures. The component displays supplied state; it never requests data or decides whether evidence is available.

### UiInput and UiFormField

[`UiInput`](../../app/components/ui/UiInput.vue) is a text input with a string `v-model`. `size` is `sm`, `md` (default) or `lg`. `invalid` and `disabled` default to false. Native attributes and listeners target the input. `invalid` supplies `aria-invalid`; otherwise a caller's native attribute is preserved. The typed `ui.root` override precedes root `class`.

Use `rekaChild` only when a Reka input composes this control with `as-child`. In that mode Reka owns the value and input/composition events; put the model on Reka, not both controls. Ordinary input mode keeps Vue's native model and IME handling.

`inset` defaults to false on inputs and selection controls. Use it inside an inset `UiFormField`, not as an unframed standalone input: the field supplies the label, surface, padding, corners and whole-field focus ring. This keeps grouped forms consistent without a second border around each control.

[`UiFormField`](../../app/components/ui/UiFormField.vue) requires `label`. Optional `id`, `help` and `error` associate visible text with the real control. Without `id`, Vue supplies a stable server/client ID. `hideLabel` and `inset` default to false; `size` is `md` (default) or `lg`. The default slot receives a `control` object with `id`, `aria-describedby` and `aria-invalid`; bind that object to the input or control. The `error` slot adds actions beside the supplied error text. Typed parts are `root`, `field`, `label`, `help` and `error`. Ordinary attributes and root `class` target the outer field, not its slotted control.

```vue
<UiFormField label="Package name" :error="searchError">
  <template #default="{ control }">
    <UiInput v-bind="control" v-model="packageName" type="search" autocomplete="off" />
  </template>
</UiFormField>
```

Fields own association and presentation, not validation or request state. Keep supplied IDs unique. Use visible labels where possible; compact presentation may hide them visually without removing their accessible names.

For joined controls, put corner classes on `ui.root`. The inset root owns the continuous surface, including space occupied by an error. `ui.field` targets the padded label/control area and its focus frame; it inherits the root's corners.

### UiCombobox

[`UiCombobox`](../../app/components/ui/UiCombobox.vue) displays remote, caller-owned `items`. Each `UiComboboxItem` has `value`, `label` and optional `description` and `meta`. It uses a string-or-null selected `v-model` and a string `v-model:search-term`; defaults are null and empty. Incoming model changes synchronize silently. Selection writes its display label without emitting `search`; a genuine native search edit emits `search`, so the form owner can invalidate its selection.

The component never fetches or filters remote results. `loading` defaults to false; `loadingText` is required. `emptyText` and `errorText` keep no-results and failure content distinct. `disabled` and `invalid` default to false. `size` is `sm`, `md` (default) or `lg`. Native IDs, ARIA and listeners target the search input, not the outer group.

Slots are `item({ item })`, `loading`, `empty` and `error`. The `select` event supplies the chosen item. Typed `ui` parts are `root`, `anchor`, `leadingIcon`, `input`, `content`, `viewport` and `item`. Root `class` overrides only the root. Reka owns keyboard, selection and native composition behavior.

Opening and search are user interactions. Background results, controlled prefill and a selection's display-label update do not reopen the package popup.

An explicit search retry restores input focus before refetching. Refreshing items alone does not open the popup.

### UiSelectMenu

[`UiSelectMenu`](../../app/components/ui/UiSelectMenu.vue) is a searchable single-selection control. `items` defaults to an empty list. Each `SelectOption` has `value`, `label` and optional `description`, `disabled` and `separatorBefore`. The string-or-null selected `v-model` defaults to null. It never resolves versions or constructs choices.

| Prop                           | Contract                                                                                      |
| ------------------------------ | --------------------------------------------------------------------------------------------- |
| `size`                         | `sm`, `md` (default) or `lg`                                                                  |
| `disabled`, `loading`, `inset` | Owner-supplied booleans, default false                                                        |
| `placeholder`                  | Used for null selection; defaults to Select an option                                         |
| `loadingText`                  | Visible pending text beside a Lucide loader; defaults to Loading options…                     |
| `search`                       | Optional `SelectSearch`: caller-owned `filter` plus optional `placeholder` and `emptyMessage` |
| `anchor`                       | Optional element for popup alignment; defaults to the trigger                                 |
| `ui`                           | Typed `root`, `trigger`, `value`, `icon`, `content`, `search`, `viewport` and `item` classes  |

Native IDs, ARIA and listeners target the trigger, while root `class` targets the outer layout element. Reka owns the popup, listbox, focus and virtualized rows. Search is local to the popup and clears when it closes. Disabled entries are announced as disabled, ignore pointer activation and are skipped by keyboard selection.

Slots are `value({ value, item })`, `item({ value, item })` and `empty`. A non-null controlled value stays selected even when it is outside `items`; the component does not insert it into the choices or replace it with the placeholder. Use the value slot when its display label needs caller-owned meaning. The comparison form uses that slot to retain a reverse-route To release without widening the choices for a new selection.

### Comparison form ownership

The shared comparison form composes fields and controls directly. The home and header presentations use visible Package, From version and To version labels. The composable owns package search, version metadata, tag/release identities, defaults and filtering; generic UI owns none of these.

Keep the Compare versions button vertically centered in its cell, both beside the fields and when the form wraps.

Real comparison identity transitions prefill the draft after mount, including cached Back/Forward navigation. Explicit user events invalidate dependent selections. Incoming props and late metadata do not impersonate edits, clear seeded releases or replace a non-null To selection with latest. A formatting or alias convergence of the same comparison preserves an intentionally edited draft.

Successful submission keeps the draft instead of clearing it. Displayed identity and evidence remain route-owned while the form is edited. Equal releases stay valid; selecting a tag that resolves to the other selected release does not imply an invalid comparison. No changes-not-applied banner or Reset control is needed.

### Comparison identity and release dates

[`ComparisonIdentity`](../../app/components/comparison/ComparisonIdentity.vue) displays the route-owned package, resolved release pair and description. Keep one active page heading that names the package and compared releases. Highlight the exact target release in the heading without repeating the pair below it. Show publication dates in the first Quick comparison row, under the corresponding From and To column headers. Keep loading distinct from “N/A” (not available).

Dates use the exact release's npm publication timestamp, formatted in UTC inside a native `time` element. Collection times and registry bookkeeping dates are different facts. See [publication-time evidence](evidence.md) for the bounded source and cache contract.

Release dates load independently after the client mounts. Their observer is registered before the page's first `await`, but SSR does not request them. Pending dates use decorative Lucide icons and one polite announcement. A missing side stays unavailable without hiding the other date. Failed or incomplete lookups are fetched again when the comparison is reopened; there is no date retry button. Terminally unresolved declarations show unavailable dates rather than an endless loader. A previous pair's dates must not appear under a new identity.

### UiAlert

[`UiAlert`](../../app/components/ui/UiAlert.vue) is a shared feedback surface, not an error decoder. Its `color` is `neutral` (default), `warning` or `error`. Its `role` defaults to `status` for polite updates; use `alert` for an important failure such as unavailable declarations. Color does not choose the announcement's urgency.

Optional `title`, `description` and a statically imported `icon` provide ordinary content. The default slot accepts additional content; `actions` holds caller-owned buttons or links. The `title` and `description` slots replace those elements and receive their part's `class`. Use the title slot when the page needs a particular heading level.

Typed `ui` parts are `root`, `icon`, `body`, `title`, `description` and `actions`. Attributes and root `class` target the outer `div`. Keep provider errors private. Supply a sanitized explanation and a useful action from the domain owner.

```vue
<UiAlert color="error" role="alert" title="This comparison couldn’t be loaded.">
  <p>Check the package and versions, then try again.</p>
  <template #actions>
    <UiButton to="/" variant="link">Try again from package search</UiButton>
  </template>
</UiAlert>
```

### UiBadge

[`UiBadge`](../../app/components/ui/UiBadge.vue) is a noninteractive `span` for a short, supplied label. `color` is `neutral` (default), `change` or `warning`; `variant` is `soft` (default) or `outline`; `size` is `sm` (default) or `md`. There is no success or upgrade-safe role.

The default slot supplies the label. An optional statically imported `icon` is decorative; the `icon` slot replaces it inside a sized decorative wrapper. Typed `ui` parts are `root`, `icon` and `label`. Native attributes and root `class` reach the outer span. It has no models or activation events.

The domain owner chooses the label and color. Put a badge inside a UiTooltip trigger when it needs an explanation; do not make the badge itself a second button or disable uncertain evidence.

### UiTooltip and UiPopover

[`UiTooltip`](../../app/components/ui/UiTooltip.vue) requires `label`, the accessible name of its native button. Its `trigger` slot supplies the visible button content; the default slot contains plain explanatory text. Omit the optional `open` model for local state, or control `open` / `update:open` to coordinate a group. Hover has a short delay; focus and tap also expose the explanation. Activating an already-hovered trigger keeps its help available. Escape and outside interaction dismiss it.

Do not put links or controls in a tooltip. [`UiPopover`](../../app/components/ui/UiPopover.vue) is the interactive alternative. It requires a controlled `open` model and a `label` for its dialog content. Its `trigger` slot supplies a native button's visible content; the default slot may contain links, bounded lists and other controls.

Popover hover opens without stealing focus. Pointer travel from trigger to content cancels the 150 ms hover-close timer. The first click on a hover-open trigger makes it persistent; touch never starts a hover timer. Reka owns normal activation, outside dismissal, Escape and focus return. Domain consumers own which group is open. Native links retain their copied destinations, modifier-click and new-tab behavior; hovering does not collect dependency metadata.

Both components expose typed `ui.trigger` and `ui.content` parts. Native attributes, listeners and `class` target the trigger button; `class` follows `ui.trigger`. Content is portalled, uses the shared popover surface, and remains bounded by the viewport with a collision gap. `RowHelp` and surface badges keep their explanation and evidence meaning outside these generic controls.

### Comparison reading and evidence

Keep the order **Overview → AI migration notes → Quick comparison → Evidence & details**. The overview heading says “Before upgrading” or “Before downgrading” according to version precedence. Comparisons without a direction use “at a glance.” When the Node.js requirement changes, show a **Node ranges** jump link beside the target release’s Node.js requirement. Overview metrics are not jump navigation. Exact package and source links remain in Sources & collection times. AI source excerpts have their own evidence index.

The quick comparison uses the existing comparison projections, with all declaration and measurement rows plus explicit deprecation notices. Labels are bold and uppercase. Rows have a minimum height, not a fixed clipping height. Highlight the whole changed value with padding; a difference is not a warning. Keep positive advisory matches amber in either release and leave zero or unknown counts neutral. Break Node `||` alternatives onto separate lines without dropping operators or ranges.

Evidence & details is a vertical stack of full-width disclosures: Dependencies, Peer dependencies, Imports, exports & types, Install scripts, Security advisories, then Sources & collection times. Do not repeat the Quick comparison as an outer three-column evidence table.

[`ComparisonEvidenceSection`](../../app/components/comparison/ComparisonEvidenceSection.vue) gives each disclosure a left-aligned title and a short description of what readers will find inside, a right-aligned plus icon, and a quiet bottom border. The button uses the title as its accessible name and the explanatory text as its accessible description. Keep counts, coverage, and paired version frames in the expanded body without repeating a total when the breakdown already tells the story. Version columns use From version and To version.

Keep nonexpanding facts and measurements in the Quick comparison. Their existing `comparison-*` targets belong to those rows. Expandable evidence keeps its own `comparison-*` and `details-comparison-*` targets, including nested JavaScript and type declarations. Never duplicate a target between the quick table and detailed evidence.

Citation activation opens the required state before scrolling. Direct fragments, repeated same-fragment activation and history navigation also reveal hidden targets, including the source excerpt's own disclosure. Retry a reveal when the requested evidence has not rendered yet, not on every later measurement update. Modified anchor activation retains native navigation without moving the current page.

AI notes keep their supplied kind, basis, text, source order and citation numbers. Pending notes use a visible Lucide loader and status text. Their disclosure cannot expand while pending, but the pending status remains accessible. Declaration failure and briefing feedback share UiAlert; AI unavailability never hides useful package facts. SSR/stored reads and read-only socket reconnects do not start generation. Client comparison activation retains the existing submit-and-follow workflow.

### Detailed evidence families

Dependency, peer, advisory and surface version frames share a quiet bordered card, rounded corners and compact padding. They appear side by side above 700 px and stack below it. Show the actual From/To release and count or coverage in each header. Keep headers visible while their own lists scroll. [`RowViewport`](../../app/components/comparison/RowViewport.vue) measures six rendered rows, including wrapping; do not replace that policy with a guessed pixel height.

Dependency summaries keep range and optional-status changes together without resolving installed versions. Optional markers are neutral badges. Changed-dependency links retain the activation-only lowest-published-match resolver; opening or hovering a panel does not fetch metadata.

Advisory matches are amber in either release. Zero and unavailable counts stay neutral. Keep alias grouping, confirmed shared matches and unconfirmed one-sided matches under incomplete coverage. An unavailable summary retains its advisory link. Never rename an incomplete result to fixed, removed or safe.

Surface trees retain branching guides without horizontal row dividers. Literal paths, wildcard patterns, folders, blocked targets and absent declarations are different facts. Do not reorder conditional branches or type mappings. The path preview keeps its domain-owned interaction because Arrow Down, touch scrolling, exact-version focus identity and close/focus return go beyond a plain summary popover.

Install commands remain visible before file inspection completes. Keep declaration and implementation summaries outside the independent version scrollers. Preserve coverage, unchecked-package explanations and exact-version file/line links. JavaScript excerpts use escaped text spans for highlighting; incomplete or non-JavaScript excerpts remain complete plain text. Neither parsing nor static findings execute the code or establish safety.

Fact sources retain exact-release links and supplied collection times. Those times are not release publication dates or advisory modification dates. AI excerpts remain in the separate evidence index; do not expose private archive inventories or evidence packets to support styling.

## Motion and loading

Use a decorative Lucide `LoaderCircle` beside visible pending text. Rotate it under normal motion. Under reduced motion, keep the icon and text but stop rotation. A skeleton or stationary dots alone are not the loading treatment.

Declarations, measurements, advisories, publication dates and AI notes have independent states. Do not replace useful facts with a page-wide spinner when a supplementary tier is pending. Keep pre-hydration feedback until real comparison content is present.

Transitions are short and purposeful. Respect reduced motion for page entry, form relocation, focus effects and scrolling. Never require animation to understand state.

Start the homepage hero and initial form entrance after mount so they run after server-rendered HTML hydrates. Return navigation replays the hero entrance and moves the existing draft between the homepage and header. Keep the destination form mounted while it consumes its relocation state; do not key or transform an ancestor in a way that remounts or shifts it during the movement. Browser Back and Forward follow the same motion rules.

## Extending the system

Start from a real page need. Reuse semantic tokens and an existing recipe before introducing a component or variant. Keep domain interpretation in its comparison owner; keep simple structure as native HTML. A repeated reading or interaction policy is a useful component boundary, not the existence of an HTML tag.

For a justified generic component, define only applicable semantic props, controlled models/events, content slots and typed style parts. Document the native attribute target and override precedence. Use the installed Reka primitive when it supplies the required interaction; document any concrete integration exception beside native code.

Migrate every caller when a contract changes and remove the obsolete path. Prove the real consumer in both browsers, including pending/error/disabled states, keyboard/touch, reduced motion and a conflicting style override. Add a permanent test for a meaningful uncertain boundary, not a copy of the component's wiring.

## Verification

Review complete pages, not isolated samples. Exercise the actual controls in Chromium and Firefox, both appearances, narrow and wide layouts, a short viewport, increased text size, keyboard and touch. Wait for the relevant rendered state before taking screenshots. See [comparison interface verification](ops/development.md#comparison-interface).

The [app-owned UI decision](adrs/app-owned-ui-foundation.md) records the ownership and dependency choice. A component recipe, successful build or screenshot is not a claim about a deployed environment.
