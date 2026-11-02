import { Match, Predicate } from 'effect';
import { getResponseHeader, setResponseHeader } from 'h3';
import type { H3Event } from 'h3';

// Match only scalar absence, not H3's recursive event type. Native H3 calls preserve thrown identity.
const applyContentTypeDefault = Match.fn((event: H3Event) =>
  Predicate.isUndefined(getResponseHeader(event, 'x-content-type-options')),
).pipe(
  Match.when(true, (_missing, event) => {
    setResponseHeader(event, 'X-Content-Type-Options', 'nosniff');
  }),
  Match.orElse(() => undefined),
);

const applyReferrerDefault = Match.fn((event: H3Event) =>
  Predicate.isUndefined(getResponseHeader(event, 'referrer-policy')),
).pipe(
  Match.when(true, (_missing, event) => {
    setResponseHeader(event, 'Referrer-Policy', 'strict-origin-when-cross-origin');
  }),
  Match.orElse(() => undefined),
);

/** Defaults only: Nitro's error responder and route-specific stricter policies keep ownership. */
export const applyResponseSecurityPolicy = (event: H3Event): void => {
  applyContentTypeDefault(event);
  applyReferrerDefault(event);
};
