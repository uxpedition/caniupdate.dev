import assert from 'node:assert/strict';

import type { BrowserType, Page } from 'playwright';

import { comparisonStatusRuntime } from './comparisonStatus.ts';

type MotionSample = {
  target: 'hero' | 'intro' | 'form' | 'content';
  kind: 'animation' | 'transition';
  transform: string;
  opacity: string;
};

declare global {
  interface Window {
    comparisonMotion: MotionSample[];
  }
}

const observeMotion = async (page: Page) => {
  await page.addInitScript(() => {
    window.comparisonMotion = [];

    // Inline listeners survive serialization without a transpiler-injected function-name helper.
    for (const eventType of ['animationstart', 'transitionrun']) {
      document.addEventListener(
        eventType,
        (event) => {
          if (!(event.target instanceof HTMLElement)) return;
          const element = event.target;

          const target = element.matches('.comparison-form')
            ? 'form'
            : element.querySelector(':scope > #hero-title')
              ? 'hero'
              : element.matches('section[aria-label="Compare package versions"]')
                ? 'intro'
                : element.matches('.comparison-shell')
                  ? 'content'
                  : undefined;

          if (target === undefined) return;

          if (event instanceof TransitionEvent && event.propertyName !== 'transform') return;
          const style = getComputedStyle(element);
          window.comparisonMotion.push({
            target,
            kind: event.type === 'animationstart' ? 'animation' : 'transition',
            transform: style.transform,
            opacity: style.opacity,
          });
        },
        true,
      );
    }
  });
};

const waitForRest = async (page: Page) => {
  await page.waitForFunction(() =>
    document.getAnimations().every((animation) => {
      const target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null;

      return (
        !(target instanceof Element) ||
        !target.matches('.comparison-form, .homepage-hero-entrance, .homepage-form-entrance, .comparison-shell') ||
        animation.playState === 'finished'
      );
    }),
  );
  await page.waitForFunction(() => !document.querySelector('.comparison-form--moving'));
  await page.waitForFunction(() => document.querySelectorAll('nav a[href="/"]').length <= 1);
};

const assertRelocation = async (page: Page, reduced: boolean, direction: string) => {
  if (!reduced) {
    await page.waitForFunction(() => window.comparisonMotion.some(({ target }) => target === 'form'));
    const samples = await page.evaluate(() => window.comparisonMotion.filter(({ target }) => target === 'form'));
    assert.ok(
      samples.some(({ transform }) => transform !== 'none' && transform !== 'matrix(1, 0, 0, 1, 0, 0)'),
      `${direction}: form visibly moves`,
    );
    const content = (await page.locator('.comparison-shell').count()) ? 'content' : 'hero';
    await page.waitForFunction(
      (expected) => window.comparisonMotion.some(({ target }) => target === expected),
      content,
    );
  }

  await waitForRest(page);

  if (reduced) assert.deepEqual(await page.evaluate(() => window.comparisonMotion), [], direction);
  assert.equal(await page.locator('.comparison-form').evaluate((form) => getComputedStyle(form).transform), 'none');
};

const resetSamples = async (page: Page) => {
  await page.evaluate(() => {
    window.comparisonMotion = [];
  });
};

const verifyHomepageEntrance = async (page: Page, origin: string, reduced: boolean) => {
  await observeMotion(page);
  await page.goto(origin);
  await page.getByRole('combobox', { name: 'Package', exact: true }).waitFor();

  if (!reduced) {
    await page.waitForFunction(
      () =>
        window.comparisonMotion.some(({ target }) => target === 'hero') &&
        window.comparisonMotion.some(({ target }) => target === 'intro'),
    );
  }

  await waitForRest(page);

  if (reduced) assert.deepEqual(await page.evaluate(() => window.comparisonMotion), [], 'static homepage');
};

const chooseVersions = async (page: Page) => {
  await page.getByRole('combobox', { name: 'Package', exact: true }).fill('review');
  await page.getByRole('option', { name: /^review-fixture/ }).click();
  await page.getByRole('combobox', { name: 'From version', exact: true }).click();
  await page.getByRole('option', { name: '1.0.0', exact: true }).click();
  await page.getByRole('combobox', { name: 'To version', exact: true }).click();
  await page.getByRole('option', { name: '2.0.0', exact: true }).click();
};

const verifyRoundTrip = async (page: Page, origin: string, reduced: boolean) => {
  await chooseVersions(page);
  await resetSamples(page);
  await page.getByRole('button', { name: 'Compare versions', exact: true }).click();
  await page.waitForURL(`${origin}/review-fixture/1.0.0...2.0.0`);
  await page.locator('#comparison-node').waitFor();
  await assertRelocation(page, reduced, 'home to comparison');
  await resetSamples(page);
  await page.locator('nav a[href="/"]').click();
  await page.waitForURL(`${origin}/`);
  await page.locator('#hero-title').waitFor();
  await assertRelocation(page, reduced, 'comparison to home');
};

const verifyHistoryMotion = async (page: Page, reduced: boolean) => {
  await resetSamples(page);
  await page.goBack();
  await page.locator('#comparison-node').waitFor();
  await assertRelocation(page, reduced, 'browser Back to comparison');
  await resetSamples(page);
  await page.goForward();
  await page.locator('#hero-title').waitFor();
  await assertRelocation(page, reduced, 'browser Forward to home');
  await page.getByRole('combobox', { name: 'Package', exact: true }).focus();
  assert.equal(await page.locator('#package-search').evaluate((input) => document.activeElement === input), true);
  assert.equal(await page.locator('#hero-title').count(), 1, 'only one homepage heading remains');
};

const verifyMotionPage = async (page: Page, origin: string, reduced: boolean) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await verifyHomepageEntrance(page, origin, reduced);
  await verifyRoundTrip(page, origin, reduced);
  await verifyHistoryMotion(page, reduced);
  assert.deepEqual(errors, [], 'motion and navigation errors');
};

/** Real browser motion and native navigation; fixtures cannot invoke paid generation. */
export const verifyComparisonMotion = async (engine: BrowserType) => {
  const runtime = await comparisonStatusRuntime(0, { scenario: 'populated' });
  const browser = await engine.launch({ headless: true });

  try {
    const { origin } = await runtime.ready;

    for (const reduced of [false, true]) {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 1000 },
        reducedMotion: reduced ? 'reduce' : 'no-preference',
      });

      await verifyMotionPage(page, origin, reduced);
      await page.close();
      console.log(`${engine.name()}: homepage entrance and bidirectional form motion, reduced=${reduced}`);
    }
  } finally {
    await browser.close();
    await runtime.dispose();
  }
};
