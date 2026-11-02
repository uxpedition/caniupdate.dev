import { onScopeDispose, shallowRef, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue';

// Vue's synchronous watcher captures each value; native timers and scope disposal own cancellation and delivery.
// An Effect scheduler would add a scheduling boundary and change the flush:'sync' adapter's observable order.
export const useDebouncedRef = <T>(source: MaybeRefOrGetter<T>, delayMs: number): Ref<T> => {
  const debouncedValue = shallowRef<T>(toValue(source));
  let timeout: ReturnType<typeof setTimeout> | undefined;

  const stop = watch(
    () => toValue(source),
    (value) => {
      clearTimeout(timeout);

      timeout = setTimeout(() => {
        debouncedValue.value = value;
        timeout = undefined;
      }, delayMs);
    },
    { flush: 'sync' },
  );

  onScopeDispose(() => {
    stop();
    clearTimeout(timeout);
  });

  return debouncedValue;
};
