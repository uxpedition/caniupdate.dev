import { Effect, MutableHashMap, MutableHashSet, Number as Num, Ref, Schema } from 'effect';

import type { PublishedFile } from '../../../shared/comparison/evidence/tarball.defs';

const isSourcePath = Schema.is(Schema.String.check(Schema.isPattern(/\.(?:[cm]?js|json|gyp)$/)));

// Final native decode calls reset UTF-8 state, including after a fatal decoding failure.
const sourceDecoder = new TextDecoder('utf-8', { fatal: true });

/** Source bytes exist only while inspecting this archive; never part of the cached value. */
export class ArchiveSources {
  readonly files = MutableHashMap.empty<string, string>();
  private readonly budget = Ref.makeUnsafe({ reserved: 0, count: 0 });
  private readonly selected = MutableHashSet.empty<string>();

  readonly allowance = Effect.fnUntraced(function* (
    this: ArchiveSources,
    file: PublishedFile,
  ): Effect.fn.Return<number> {
    if (file.type !== 'file' || !isSourcePath(file.path)) return 0;

    const accepted = yield* Ref.modify(this.budget, (budget) =>
      Num.isGreaterThan(file.size, 256 * 1024) ||
      Num.isGreaterThan(Num.sum(budget.reserved, file.size), 2 * 1024 * 1024) ||
      Num.isGreaterThanOrEqualTo(budget.count, 128)
        ? [false, budget]
        : [true, { reserved: Num.sum(budget.reserved, file.size), count: Num.increment(budget.count) }],
    );

    if (!accepted) return 0;
    MutableHashSet.add(this.selected, file.path);

    return file.size;
  });

  readonly capture = Effect.fnUntraced(function* (
    this: ArchiveSources,
    file: PublishedFile,
    text: Uint8Array,
  ): Effect.fn.Return<void> {
    if (!MutableHashSet.has(this.selected, file.path) || !Num.Equivalence(text.length, file.size)) return;
    yield* Effect.try(() => sourceDecoder.decode(text)).pipe(
      Effect.map((source) => {
        MutableHashMap.set(this.files, file.path, source);
      }),
      // A reached file without complete UTF-8 text becomes an explicit analysis gap.
      Effect.catch(() => Effect.void),
    );
  });
}
