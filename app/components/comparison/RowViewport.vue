<script lang="ts">
import { Array as Array_, Boolean as Boolean_, Iterable, Number as Number_, Option, pipe } from 'effect';
import { constUndefined } from 'effect/Function';

const firstSix = Iterable.take(6);

const exceedsRowLimit = Number_.isGreaterThan(6);
</script>

<script setup lang="ts">
import { computed, ref, useTemplateRef, watchPostEffect } from 'vue';

const props = defineProps<{ count: number; rows: string; label: string }>();

const viewport = useTemplateRef<HTMLDivElement>('viewport');

const maxHeight = ref<string>();

const overflowing = computed(() => exceedsRowLimit(props.count));

// Vue must discover dependencies and register cleanup synchronously in its post-flush watcher.
watchPostEffect((onCleanup) => {
  const element = viewport.value;

  if (!element) return;

  // querySelectorAll needs its DOM receiver; consume only six entries before snapshotting.
  const rows = pipe(element.querySelectorAll<HTMLElement>(props.rows), firstSix, Array_.fromIterable);

  const count = props.count;

  const last = Array_.get(rows, 5);

  const measureLast = Option.match<undefined, HTMLElement, string>({
    onNone: constUndefined,
    // Geometry getters need live DOM receivers, in bottom/top/scrollTop order.
    // Native px serialization preserves fractional and non-finite numeric behavior.
    onSome: (row: HTMLElement) =>
      `${Number_.sum(Number_.subtract(row.getBoundingClientRect().bottom, element.getBoundingClientRect().top), element.scrollTop)}px`,
  });

  const measureOverflow = Boolean_.match({
    onFalse: constUndefined,
    onTrue: () => measureLast(last),
  });

  const measure = () => {
    maxHeight.value = measureOverflow(exceedsRowLimit(count));
  };

  // ResizeObserver owns native observation; reuse this watcher's captured rows/count on callbacks.
  const observer = new ResizeObserver(measure);

  for (const row of rows) observer.observe(row);

  observer.observe(element);
  measure();
  onCleanup(() => observer.disconnect());
});
</script>

<template>
  <div
    ref="viewport"
    class="min-w-0 overflow-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    :style="{ maxHeight }"
    :tabindex="overflowing ? 0 : undefined"
    :role="overflowing ? 'region' : undefined"
    :aria-label="overflowing ? label : undefined"
  >
    <slot />
  </div>
</template>
