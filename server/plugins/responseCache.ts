import { Match } from 'effect';
import { constVoid } from 'effect/Function';
import { getRequestURL } from 'h3';
import { defineNitroPlugin } from 'nitropack/runtime';

import { applyResponseCachePolicy } from './_internals/responseCachePolicy';

const bufferHtml = Match.type<string>().pipe(
  Match.when('/', constVoid),
  Match.orElse(() => false),
);

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('render:route', (renderContext, { event }) => {
    // Nitro owns this synchronous write; home must not reset a previous streaming decision.
    // Buffer non-home HTML until route-specific SSR cache eligibility is known before sending.
    const prefersStream = bufferHtml(getRequestURL(event).pathname);

    if (prefersStream === false) renderContext.prefersStream = prefersStream;
  });

  nitroApp.hooks.hook('beforeResponse', applyResponseCachePolicy);
});
