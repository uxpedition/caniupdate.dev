import { Effect, Fiber } from 'effect';
import type { Page } from 'playwright';

import { playwrightCall } from './browserAccess.ts';
import { captureSearchDiagnostics, captureSearchInput } from './browserDiagnostics.ts';
import type { BrowserOutcome } from './browserScenario.ts';
import { DEPLOYED_COMPARISON } from './comparisonFixture.ts';
import type { SmokeConfig } from './config.ts';
import { decodePackageSearchResponse } from './contracts.ts';
import { SmokeFailure } from './errors.ts';

export const searchPackage = (
  page: Page,
  config: SmokeConfig,
  outcome: BrowserOutcome,
): Effect.Effect<void, SmokeFailure> =>
  Effect.gen(function* () {
    outcome.search = yield* Effect.sync(() => captureSearchDiagnostics(page, config));

    yield* playwrightCall('browser-interaction', () =>
      page.waitForFunction(() => {
        const input = document.querySelector('#package-search');

        return input instanceof HTMLInputElement && !input.disabled;
      }),
    );

    const responseFiber = yield* Effect.forkChild(
      playwrightCall('browser-interaction', () =>
        page.waitForResponse((candidate) => {
          const url = new URL(candidate.url());

          return (
            url.origin === config.frontendOrigin.origin &&
            url.pathname === '/api/search' &&
            url.searchParams.get('text') === DEPLOYED_COMPARISON.packageName
          );
        }),
      ),
      { startImmediately: true },
    );

    yield* Effect.yieldNow;
    yield* playwrightCall('browser-interaction', () =>
      page.locator('#package-search').fill(DEPLOYED_COMPARISON.packageName),
    );

    const response = yield* Fiber.join(responseFiber);
    const search = yield* decodePackageSearchResponse(playwrightCall('browser-interaction', () => response.json()));

    if (response.status() !== 200 || !search.data.some((item) => item.name === DEPLOYED_COMPARISON.packageName)) {
      return yield* Effect.fail(new SmokeFailure('package-search'));
    }

    yield* playwrightCall('browser-interaction', () =>
      page.getByRole('option', { name: DEPLOYED_COMPARISON.searchOptionName }).first().click(),
    );
  }).pipe(Effect.tapError(() => captureSearchInput(page, outcome.search)));
