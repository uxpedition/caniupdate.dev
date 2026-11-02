import { Number, Predicate, Schema, String } from 'effect';
import type { RouterOptions } from 'vue-router';

/**
 * Nuxt resolves `to.hash` as soon as the router is ready, but this app renders its anchors from
 * client-side data: on a refresh the comparison rows and evidence entries do not exist yet. Vue
 * Router then reports VUE_ROUTER_R0042 and never retries, so the deep link never scrolls. Wait for
 * the anchor to render instead, then scroll to it. This replaces Nuxt's default scroll behavior.
 */
const ANCHOR_TIMEOUT_MS = 30_000;

type RouterScrollBehavior = NonNullable<RouterOptions['scrollBehavior']>;

type AnchorPosition = { el: Element; top: number; behavior: 'auto' };

const anchorId = String.slice(1);

const normalizePagePath = String.replace(/\/$/, '');

const isScrollDisabled = Schema.is(Schema.Literal(false));

// DOM lookup and observation must stay native so already-rendered anchors resolve in the same Promise phase.
const findAnchor = (hash: string): Element | null => document.getElementById(anchorId(hash));

const waitForAnchor = (hash: string, timeoutMs: number): Promise<Element | null> => {
  const rendered = findAnchor(hash);

  if (Predicate.isTruthy(rendered)) return Promise.resolve(rendered);

  const { promise, resolve } = Promise.withResolvers<Element | null>();

  const observer = new MutationObserver(() => {
    const anchor = findAnchor(hash);

    if (Predicate.isNull(anchor)) return;
    observer.disconnect();
    clearTimeout(timeout);
    resolve(anchor);
  });

  const timeout = setTimeout(() => {
    observer.disconnect();
    resolve(null);
  }, timeoutMs);

  observer.observe(document.documentElement, { childList: true, subtree: true });

  return promise;
};

const cssOffset = (value: string): number => {
  const parsed = Number.Number.parseFloat(value);

  // Preserve parseFloat's prefix parsing and the original falsy fallback, including NaN and negative zero.
  return Predicate.isTruthy(parsed) ? parsed : 0;
};

// Read and coerce the anchor margin before reading the root padding; computed styles are live DOM values.
const scrollOffset = (anchor: Element): number =>
  Number.sum(
    cssOffset(getComputedStyle(anchor).scrollMarginTop),
    cssOffset(getComputedStyle(document.documentElement).scrollPaddingTop),
  );

const revealAnchor = (anchor: Element): void => {
  const disclosure = anchor.closest('details');

  if (!Predicate.isNull(disclosure) && !Predicate.isTruthy(disclosure.open)) disclosure.open = true;
};

const anchorPosition = async (hash: string): Promise<AnchorPosition | false> => {
  const anchor = await waitForAnchor(hash, ANCHOR_TIMEOUT_MS);

  if (Predicate.isNull(anchor)) return false;
  revealAnchor(anchor);

  return { el: anchor, top: scrollOffset(anchor), behavior: 'auto' };
};

const isSamePage = (to: { path: string }, from: { path: string }): boolean =>
  String.Equivalence(normalizePagePath(to.path), normalizePagePath(from.path));

// Vue Router consumes a native Promise; keep anchor waits and callback/getter reads in their existing phases.
const scrollBehavior: RouterScrollBehavior = async (to, from, savedPosition) => {
  if (isSamePage(to, from)) {
    if (Predicate.isTruthy(from.hash) && !Predicate.isTruthy(to.hash)) return savedPosition ?? { left: 0, top: 0 };

    return Predicate.isTruthy(to.hash) ? anchorPosition(to.hash) : false;
  }

  const scrollToTop = Predicate.isFunction(to.meta.scrollToTop) ? to.meta.scrollToTop(to, from) : to.meta.scrollToTop;

  if (isScrollDisabled(scrollToTop)) return false;

  // Native truthiness narrows Router's nullable position without changing its fallback policy.
  if (savedPosition) return savedPosition;

  return Predicate.isTruthy(to.hash) ? anchorPosition(to.hash) : { left: 0, top: 0 };
};

export default { scrollBehavior } satisfies Partial<RouterOptions>;
