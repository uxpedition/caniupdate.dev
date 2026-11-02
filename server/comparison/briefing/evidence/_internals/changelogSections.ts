import { Array, Iterable, Option, String } from 'effect';

import { compareSemver, isExactSemver } from '../../../../../shared/comparison/package/compareSemver';

const matchVersion = String.match(
  /v?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?/,
);

const matchVersionInText = String.match(/\b(?:v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);

const removeVersionPrefix = String.replace(/^version(?:\s*[:=]\s*|\s+)/i, '');

const matchRemainder = String.match(/^[\]([{:;,/\\\-–—\s]/);

const matchUnreleased = String.match(/^\[?unreleased(?:\]|\b)/i);

const matchFence = String.match(/^ {0,3}(`{3,}|~{3,})/);

const matchAtx = String.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*?)\s*|[ \t]*)$/);

const removeClosingHashes = String.replace(/[ \t]+#+[ \t]*$/, '');

const matchSetext = String.match(/^ {0,3}(=+|-+)[ \t]*$/);

const splitLines = String.split(/\r\n|\n|\r/);

const afterOpeningBracket = String.slice(1);

const startsBracket = String.startsWith('[');

const startsClosingBracket = String.startsWith(']');

const startsV = String.startsWith('v');

type Heading = {
  line: number;
  level: number;
  version: string | null;
  unreleased: boolean;
};

type ParsedHeading = { heading: Heading; nextLine: number };

type FenceLine = { marker: '`' | '~'; length: number };

type HeadingCursor = {
  fence: FenceLine | null;
  nextLine: number;
  headings: Heading[];
};

type ChangelogSection = { version: string; text: string };

type ChangelogExtraction = { sections: ChangelogSection[]; reason: string | null };

type SectionSelection = { sections: ChangelogSection[]; hasVersion: boolean; hasSelected: boolean };

const matchAtStart = Option.filter((match: RegExpMatchArray) => match.index === 0);

const validVersionRemainder = Option.filter(
  (text: string) =>
    Option.isNone(matchVersionInText(text)) && (String.isEmpty(text) || Option.isSome(matchRemainder(text))),
);

const fenceFromMatch = Option.flatMap((match: RegExpMatchArray): Option.Option<FenceLine> => {
  const marker = match[1]?.[0];

  return marker === '`' || marker === '~' ? Option.some({ marker, length: match[1]?.length ?? 0 }) : Option.none();
});

function prepareHeading(content: string, packageName: string) {
  const trimmed = String.trim(content);
  const bracketed = startsBracket(trimmed);
  const unbracketed = bracketed ? String.trimStart(afterOpeningBracket(trimmed)) : trimmed;
  const unprefixed = removeVersionPrefix(unbracketed);
  const packagePrefix = `${packageName}@`;

  return {
    value: String.startsWith(packagePrefix)(unprefixed) ? String.slice(packagePrefix.length)(unprefixed) : unprefixed,
    bracketed,
  };
}

function versionRemainder(value: string, rawVersion: string, bracketed: boolean): Option.Option<string> {
  const tail = String.trimStart(String.slice(rawVersion.length)(value));

  if (bracketed && !startsClosingBracket(tail)) return Option.none();
  const remainder = bracketed ? String.trimStart(afterOpeningBracket(tail)) : tail;

  return validVersionRemainder(Option.some(remainder));
}

function headingVersion(content: string, packageName: string): string | null {
  const prepared = prepareHeading(content, packageName);

  return matchVersion(prepared.value).pipe(
    matchAtStart,
    Option.flatMap((match) => {
      const rawVersion = match[0];
      const version = startsV(rawVersion) ? afterOpeningBracket(rawVersion) : rawVersion;

      if (!isExactSemver(version)) return Option.none();

      return versionRemainder(prepared.value, rawVersion, prepared.bracketed).pipe(Option.map(() => version));
    }),
    Option.getOrNull,
  );
}

const fenceLine = (value: string): Option.Option<FenceLine> => matchFence(value).pipe(fenceFromMatch);

const atxHeading = (current: string, line: number, packageName: string): Option.Option<ParsedHeading> =>
  matchAtx(current).pipe(
    Option.map((match) => {
      const content = String.trim(removeClosingHashes(match[2] ?? ''));

      return {
        heading: {
          line,
          level: match[1]?.length ?? 6,
          version: headingVersion(content, packageName),
          unreleased: Option.isSome(matchUnreleased(String.trim(content))),
        },
        nextLine: line,
      };
    }),
  );

function setextHeading(lines: readonly string[], line: number, packageName: string): Option.Option<ParsedHeading> {
  const content = String.trim(lines[line] ?? '');

  return matchSetext(lines[line + 1] ?? '').pipe(
    Option.filter(() => !String.isEmpty(content)),
    Option.map((underline) => ({
      heading: {
        line,
        level: underline[1]?.[0] === '=' ? 1 : 2,
        version: headingVersion(content, packageName),
        unreleased: Option.isSome(matchUnreleased(content)),
      },
      nextLine: line + 1,
    })),
  );
}

function appendHeading(lines: readonly string[], line: number, packageName: string, cursor: HeadingCursor): void {
  const parsed = atxHeading(lines[line] ?? '', line, packageName).pipe(
    Option.orElse(() => setextHeading(lines, line, packageName)),
  );

  if (Option.isSome(parsed)) {
    cursor.headings.push(parsed.value.heading);
    cursor.nextLine = parsed.value.nextLine + 1;
  }
}

function parseHeadings(lines: readonly string[], packageName: string): Heading[] {
  // Cursor and heading output belong to this document; Setext consumes its underline exactly once.
  const initial: HeadingCursor = { fence: null, nextLine: 0, headings: [] };

  return Array.reduce(lines, initial, (cursor, current, line) => {
    if (line < cursor.nextLine) return cursor;
    const marker = fenceLine(current);

    if (Option.isSome(marker)) {
      const fence = cursor.fence;

      if (fence === null) cursor.fence = marker.value;
      else if (marker.value.marker === fence.marker && marker.value.length >= fence.length) cursor.fence = null;
    } else if (cursor.fence === null) appendHeading(lines, line, packageName, cursor);

    return cursor;
  }).headings;
}

const headingLine = Option.map((heading: Heading) => heading.line);

const sectionEnd = (headings: readonly Heading[], selected: Heading, lineCount: number): number =>
  Array.findFirst(
    headings,
    (heading) => heading.line > selected.line && (heading.unreleased || heading.level <= selected.level),
  ).pipe(
    headingLine,
    Option.getOrElse(() => lineCount),
  );

function selectedSections(
  lines: readonly string[],
  headings: readonly Heading[],
  from: string,
  to: string,
): ChangelogExtraction {
  const initial: SectionSelection = { sections: [], hasVersion: false, hasSelected: false };

  const selection = Array.reduce(headings, initial, (selection, heading) => {
    if (heading.version === null) return selection;
    selection.hasVersion = true;

    if (!(compareSemver(heading.version, from) > 0 && compareSemver(heading.version, to) <= 0)) return selection;
    selection.hasSelected = true;
    const end = sectionEnd(headings, heading, lines.length);
    const sectionLines = Iterable.makeBy((index) => lines[heading.line + index] ?? '', { length: end - heading.line });

    const text = String.trim(
      Iterable.reduce(sectionLines, '', (text: string, line, index) =>
        String.concat(index === 0 ? text : String.concat(text, '\n'), line),
      ),
    );

    if (!String.isEmpty(text)) selection.sections.push({ version: heading.version, text });

    return selection;
  });

  if (!selection.hasVersion)
    return { sections: selection.sections, reason: 'changelog has no unambiguous exact-version headings' };

  if (!selection.hasSelected)
    return {
      sections: selection.sections,
      reason: 'changelog has no version-matched sections in the requested interval',
    };

  return {
    sections: selection.sections,
    reason: Array.isArrayEmpty(selection.sections) ? 'version-matched changelog sections were empty' : null,
  };
}

/** Private document boundary: parse one line array, then extract the requested version interval. */
export function extractChangelogSections(
  body: string,
  packageName: string,
  from: string,
  to: string,
): ChangelogExtraction {
  const lines = splitLines(body);
  const headings = parseHeadings(lines, packageName);

  return selectedSections(lines, headings, from, to);
}
