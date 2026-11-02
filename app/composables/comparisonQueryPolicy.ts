import { flow, Match, Predicate, String } from 'effect';
import { computed, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue';

export type ComparisonQueryInputs = {
  packageName: ComputedRef<string>;
  from: ComputedRef<string>;
  to: ComputedRef<string>;
  allowed: boolean;
};

const normalizeSelector = flow((input: MaybeRefOrGetter<string>) => toValue(input), String.trim);

const hasComparisonSelectors = Predicate.and(
  Predicate.and(
    (inputs: ComparisonQueryInputs) => String.isNonEmpty(inputs.packageName.value),
    (inputs: ComparisonQueryInputs) => String.isNonEmpty(inputs.from.value),
  ),
  (inputs: ComparisonQueryInputs) => String.isNonEmpty(inputs.to.value),
);

const isComparisonQueryEnabled = Predicate.and(
  (inputs: ComparisonQueryInputs) => inputs.allowed,
  hasComparisonSelectors,
);

export const comparisonQueryGcTime = Match.type<boolean | undefined>().pipe(
  Match.when(Predicate.isTruthy, () => 5 * 60_000),
  Match.orElse(() => undefined),
);

/** Vue retains lazy, individually cached reads; eligibility must not read a later empty selector. */
export const comparisonQueryIdentity = <Key extends readonly unknown[]>(
  makeKey: (inputs: ComparisonQueryInputs) => Key,
  packageName: MaybeRefOrGetter<string>,
  from: MaybeRefOrGetter<string>,
  to: MaybeRefOrGetter<string>,
  allowed: boolean,
) => {
  const inputs = {
    packageName: computed(() => normalizeSelector(packageName)),
    from: computed(() => normalizeSelector(from)),
    to: computed(() => normalizeSelector(to)),
    allowed,
  };

  return {
    queryKey: computed(() => makeKey(inputs)),
    enabled: computed(() => isComparisonQueryEnabled(inputs)),
  };
};
