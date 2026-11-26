# App-owned UI components on Reka

**Decision:** Own the application's styles and generic `Ui*` component APIs. Reuse the installed Reka primitives for interaction and accessibility behavior. Keep the installed CVA and Tailwind-aware `cn` tools for recipes and class merging. Do not add Nuxt UI or build a copy of its full catalogue.

## Why

The application needs a cohesive homepage, comparison form and evidence-reading interface without losing existing behavior. Repeated controls need stable names for color, appearance, size, state, content and style parts. Repeating page-specific classes or creating another layer of nearly identical wrappers makes those contracts harder to maintain.

Nuxt UI is the API-design reference, not a dependency or a promise of API compatibility. The application already uses Vue, Reka, Lucide, CVA and Tailwind. An app-owned layer can reuse that stack while keeping the accepted neutral dark and low-glare light styles.

[Reka composition](https://reka-ui.com/docs/guides/composition) supports attaching primitive behavior to app components. The app still owns the resulting element's semantics, attributes, focus and accessible name. Using a primitive does not by itself prove that a complete interaction works.

## Boundaries

- Foundations own semantic tokens, typography, focus, motion and common style recipes.
- Generic `Ui*` components own rendering and interaction, with typed props, controlled models, slots and a finite `ui` style-part map.
- App composition owns branding, layout, artwork and form placement.
- Comparison components own evidence meaning, version identity, coverage, citations and domain-specific reveal behavior.
- Existing composables and services retain query, comparison and durable-job ownership. Generic UI components do not import package-evidence contracts or comparison queries.

Use native HTML where it already supplies the needed semantics. Add a component only for a repeated visual, semantic or interaction policy. A complete library of renamed layout tags, an icon registry, a theme-provider engine and a table-configuration framework are not part of this decision.

## Costs and limits

The application owns API consistency, styling and integration verification. Contributors must check real keyboard, pointer and touch behavior in Chromium and Firefox, not rely on a primitive's documentation or passing types alone.

Keep one component system. A cutover migrates every affected caller and removes the obsolete path; compatibility aliases and a parallel styled toolkit are not the end state. Create controls through real page consumers rather than implementing a speculative catalogue first.

The `ui` override surface is deliberately finite. It is an escape hatch for a specific instance, not a replacement for shared semantic props. Keep base, recipe, part override and root-class precedence documented and verified. Repeated overrides are a reason to revisit the shared recipe.

This decision changes presentation ownership, not product meaning. Missing evidence remains uncertain, AI remains supplementary and no color represents an upgrade approval. The [Effect application model](effect-application-model.md), Vue state ownership and independent evidence-query lifecycles remain in force.

## Artifacts

- [Design standards and component contracts](../design-system.md): the maintained interface language and API rules.
- [Code conventions](../../../CODE_CONVENTIONS.md): module, state and evidence boundaries.
- [Comparison interface verification](../ops/development.md#comparison-interface): runtime verification procedures.
- [Package manifest](../../../package.json): installed dependencies and quality commands.

This records the adopted architecture. It does not establish deployment or replace each implementation's runtime evidence.
