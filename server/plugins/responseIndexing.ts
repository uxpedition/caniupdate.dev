import { Match } from 'effect';
import type { H3Event } from 'h3';
import { defineNitroPlugin, useRuntimeConfig } from 'nitropack/runtime';

import { applyResponseIndexingPolicy } from './_internals/responseIndexingPolicy';

const indexingOptIn = Match.type<boolean>().pipe(
  Match.when(true, () => true),
  Match.orElse(() => false),
);

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('beforeResponse', (event: H3Event) => {
    // Nuxt resolves configuration before policy reads; only the literal true opts in.
    applyResponseIndexingPolicy(event, indexingOptIn(useRuntimeConfig(event).indexingEnabled));
  });
});
