import { parse, type Token } from 'acorn';
import { Array as Arr, Match, Result, String as Str } from 'effect';

type Segment = { text: string; kind: 'plain' | 'keyword' | 'literal' };

export function installCodeSegments(path: string, excerpt: string): Segment[] {
  const plain: Segment[] = [{ text: excerpt, kind: 'plain' }];

  if (!Arr.some(['.js', '.mjs', '.cjs'], (extension) => Str.endsWith(extension)(path))) return plain;

  // Acorn requires a mutable token sink; parse once without evaluating the supplied source.
  return Result.getOrElse(
    Result.try(() => {
      const tokens: Token[] = [];

      parse(excerpt, { ecmaVersion: 'latest', sourceType: 'module', onToken: tokens });

      const [end, parts] = Arr.mapAccum(tokens, 0, (previous, token) => [
        token.end,
        [
          { text: Str.slice(previous, token.start)(excerpt), kind: 'plain' as const },
          {
            text: Str.slice(token.start, token.end)(excerpt),
            kind: Match.value(token).pipe(
              Match.when(
                (item) => item.type.keyword !== undefined,
                () => 'keyword' as const,
              ),
              Match.when(
                (item) => item.type.label === 'string' || item.type.label === 'num',
                () => 'literal' as const,
              ),
              Match.orElse(() => 'plain' as const),
            ),
          },
        ],
      ]);

      return Arr.append(Arr.flatten(parts), { text: Str.slice(end)(excerpt), kind: 'plain' as const });
    }),
    () => plain,
  );
}
