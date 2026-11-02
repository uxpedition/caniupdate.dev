import { Array, Effect, Number as Num, Option, Schema, String } from 'effect';

type Lexer = { commands: string[][]; token: string; quote: string };

class UnsupportedShell extends Schema.TaggedError<UnsupportedShell>()('UnsupportedShell', {}) {}

const isQuotedExpansion = Schema.is(Schema.String.check(Schema.isPattern(/[\\$`]/)));

const isWhitespace = Schema.is(Schema.String.check(Schema.isPattern(/[^\S\n]/)));

const isDoubleSeparator = Schema.is(Schema.Literals(['&', '|']));

const isUnsupported = Schema.is(Schema.String.check(Schema.isPattern(/[\n<>|&$`\\*?(){}[\]#]/)));

const quotedConsumption = Effect.as(0);

const finishWord = (state: Lexer): void => {
  if (state.token) Option.map(Array.last(state.commands), (words) => words.push(state.token));
  state.token = '';
};

const quotedCharacter = Effect.fnUntraced(function* (
  char: string,
  state: Lexer,
): Effect.fn.Return<void, UnsupportedShell> {
  if (char === state.quote) state.quote = '';
  else if (isQuotedExpansion(char)) return yield* new UnsupportedShell();
  else state.token = String.concat(state.token, char);
});

const unquotedCharacter = Effect.fnUntraced(function* (
  char: string,
  next: string,
  state: Lexer,
): Effect.fn.Return<number, UnsupportedShell> {
  if (char === "'" || char === '"') state.quote = char;
  else if (isWhitespace(char)) finishWord(state);
  else if (char === ';' || (isDoubleSeparator(char) && next === char)) {
    finishWord(state);
    state.commands.push([]);

    return char === ';' ? 0 : 1;
  } else if (isUnsupported(char)) return yield* new UnsupportedShell();
  else state.token = String.concat(state.token, char);

  return 0;
});

/** Literal words and &&, ||, ; only. Unsupported shell syntax is not guessed. */
export const installCommands = (command: string): Effect.Effect<string[][] | undefined> =>
  Effect.gen(function* () {
    const state: Lexer = { commands: [[]], token: '', quote: '' };
    let index = 0;
    yield* Effect.whileLoop({
      while: () => index < String.length(command),
      body: () =>
        state.quote
          ? quotedCharacter(command[index] ?? '', state).pipe(quotedConsumption)
          : unquotedCharacter(command[index] ?? '', command[Num.increment(index)] ?? '', state),
      step: (consumed) => {
        index = Num.sum(index, Num.increment(consumed));
      },
    });

    if (state.quote) return yield* new UnsupportedShell();
    finishWord(state);

    return state.commands;
  }).pipe(Effect.catchTag('UnsupportedShell', () => Effect.succeed(undefined)));
