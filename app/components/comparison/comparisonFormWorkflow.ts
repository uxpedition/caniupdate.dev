import { Boolean, Number, Option, Predicate, Schema } from 'effect';
import { isNavigationFailure, NavigationFailureType, type NavigationFailure, type RouteLocationRaw } from 'vue-router';

import type { ComparisonTelemetryAttributes } from '#shared/telemetry/telemetryComparison';
import type { FormBounds } from '~/composables/comparisonFormState';
import type { ComparisonNavigationOutcome } from '~/composables/flowTelemetry';

export interface ComparisonSubmission {
  id: number;
  targetPath: string;
  source: FormBounds | null;
  identity: ComparisonTelemetryAttributes;
}

type ComparisonNavigationResult = void | false | NavigationFailure | RouteLocationRaw;

export const isComparisonParams = Schema.is(Schema.Struct({ packageName: Schema.String, versionPair: Schema.String }));

export const isTransformTransition = (event: TransitionEvent) => event.propertyName === 'transform';

const cancelledOutcome = () => ({ outcome: 'cancelled', reason: 'cancelled' }) satisfies ComparisonNavigationOutcome;

const nonCancelledOutcome = Boolean.match({
  onTrue: () => ({ outcome: 'success' }) satisfies ComparisonNavigationOutcome,
  onFalse: () => ({ outcome: 'failure', reason: 'navigation' }) satisfies ComparisonNavigationOutcome,
});

const successfulNavigation = Predicate.or(Predicate.isUndefined, (navigation) =>
  isNavigationFailure(navigation, NavigationFailureType.duplicated),
);

// Match native guard results, not the Router's recursively defined route records.
export const navigationOutcome = (navigation: ComparisonNavigationResult): ComparisonNavigationOutcome =>
  Boolean.match(isNavigationFailure(navigation, NavigationFailureType.cancelled), {
    onTrue: cancelledOutcome,
    onFalse: () => nonCancelledOutcome(successfulNavigation(navigation)),
  });

const projectBounds = Option.map((rect: DOMRect): FormBounds => ({
  top: rect.top,
  left: rect.left,
  width: rect.width,
  height: rect.height,
}));

export const formBounds = (rect: DOMRect | undefined): FormBounds | null =>
  Option.fromUndefinedOr(rect).pipe(projectBounds, Option.getOrNull);

const destinationWithArea = Option.liftPredicate(
  Predicate.and(
    (bounds: DOMRect) => bounds.width !== 0,
    (bounds) => bounds.height !== 0,
  ),
);

export const relocationTransform = (destination: DOMRect, source: FormBounds): string | null =>
  destinationWithArea(destination).pipe(
    Option.map((bounds) => {
      const translateX = Number.subtract(source.left, bounds.left);

      const translateY = Number.subtract(source.top, bounds.top);

      // Effect division rejects zero. Native scaling must preserve signed Infinity/NaN and later DOM getter reads.
      const scaleX = source.width / bounds.width;

      const scaleY = source.height / bounds.height;

      return `translate3d(${translateX}px, ${translateY}px, 0) scale(${scaleX}, ${scaleY})`;
    }),
    Option.getOrNull,
  );

// The callback alone reads window: importing this module during SSR never touches browser globals.
export const motionAllowed = Option.filter<HTMLFormElement>(
  () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
);
