import { Array as Arr, Effect, Match, Option, Predicate } from 'effect';

import { defineNuxtPlugin } from '#imports';

type ReloadNotice = { triggeredBy?: string };

export default defineNuxtPlugin(() => {
  // Vite owns the synchronous listener registration and disposal. https://vite.dev/guide/api-hmr#hot-on-event-cb
  if (import.meta.dev && import.meta.hot) {
    const hot = import.meta.hot;

    const reloadTrigger = Match.type<string | undefined>().pipe(
      Match.when(Predicate.isUndefined, () => 'unknown'),
      Match.orElse(() => 'file-change'),
    );

    const beforeFullReload = (event: ReloadNotice) =>
      Effect.runSync(
        Effect.logWarning('dev.hmr.full-reload').pipe(
          Effect.annotateLogs({ trigger: reloadTrigger(event.triggeredBy) }),
        ),
      );

    const disconnected = () => Effect.runSync(Effect.logWarning('dev.hmr.disconnected'));

    hot.on('vite:beforeFullReload', beforeFullReload);
    hot.on('vite:ws:disconnect', disconnected);
    hot.dispose(() => {
      hot.off('vite:beforeFullReload', beforeFullReload);
      hot.off('vite:ws:disconnect', disconnected);
    });

    Effect.runSync(
      Effect.gen(function* () {
        const entries = yield* Effect.sync(() => performance.getEntriesByType('navigation'));

        const navigation = Arr.head(entries).pipe(
          Option.filter((entry): entry is PerformanceNavigationTiming => entry instanceof PerformanceNavigationTiming),
        );

        if (Option.exists(navigation, (entry) => entry.type === 'reload'))
          yield* Effect.logInfo('dev.navigation.reload');
      }),
    );
  }
});
