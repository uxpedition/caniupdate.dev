import { Array as Arr, Function as Fn, Match, Option, Predicate, String as Str, Struct } from 'effect';

import type { SurfaceEntry } from './packageSurface.defs';

export type PreviewProps = { entry: SurfaceEntry; side: 'from' | 'to'; version: string };

export function previewDetails(props: PreviewProps) {
  return Struct.get(props.entry, props.side);
}

const separated = Str.concat(':');

export function previewIdentifier(props: PreviewProps): string {
  return Str.concat(Str.concat(separated(props.side), separated(props.version)), props.entry.path);
}

export const loadingModes = [
  { mode: 'import', label: 'import · ES modules' },
  { mode: 'require', label: 'require() · CommonJS' },
] as const;

export const hasBranches = Arr.isReadonlyArrayNonEmpty;

export const conditionTrail = Arr.join(' → ');

export const loadingConditions = Fn.flow(
  conditionTrail,
  Option.liftPredicate(Predicate.isTruthy),
  Option.getOrElse(Fn.constant('All loading styles')),
);

export const branchTarget = Fn.flow(
  Option.fromNullishOr<string | null>,
  Option.getOrElse(Fn.constant('Blocked (null)')),
);

export const loadingTarget = Match.type<string | null>().pipe(
  Match.when(null, Fn.constant('Blocked (null)')),
  Match.orElse(Fn.identity),
);

export const isPattern = Match.type<SurfaceEntry['kind']>().pipe(
  Match.when('pattern', Fn.constTrue),
  Match.orElse(Fn.constFalse),
);

const isTouch = (event: PointerEvent) => event.pointerType === 'touch';

export const hoverEvent = Option.liftPredicate(Predicate.not(isTouch));

export const touchEvent = Option.liftPredicate(isTouch);

// DOM constructors are resolved only during native event handling, never during SSR imports.
export type NativeTargetEvent = Event & { currentTarget: HTMLElement };

export const htmlEvent = Option.liftPredicate(
  (event: Event): event is NativeTargetEvent => event.currentTarget instanceof HTMLElement,
);

export const truthyId = Fn.flow(Option.fromNullishOr<string | null | undefined>, Option.filter(Predicate.isTruthy));

// Keep native focus calls synchronous: browser focus events re-enter the owning Vue instance.
export const focusPreviewId = Option.match({
  onNone: Fn.constVoid,
  onSome: (id: string) => document.getElementById(id)?.focus(),
});

const focusTouchedTarget = Option.match({
  onNone: Fn.constVoid,
  onSome: (event: NativeTargetEvent) => event.currentTarget.focus({ preventScroll: true }),
});

export const focusTouchEvent = Option.match({
  onNone: Fn.constVoid,
  onSome: (event: PointerEvent) => focusTouchedTarget(htmlEvent(event)),
});
