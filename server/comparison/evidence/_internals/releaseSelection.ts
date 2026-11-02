import { Array, Number as Num, Option, Schema, String } from 'effect';

import type { GithubEntry } from '../../../httpDependencies/github/client';

const hasRefLength = Schema.is(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)));

const hasControlCharacter = Schema.is(Schema.String.check(Schema.isPattern(/[\x00-\x1f\x7f]/)));

const hasUnsafeRefCharacter = Schema.is(Schema.String.check(Schema.isPattern(/[\\%?#~^:*[\]\s]/)));

const hasTraversal = String.includes('..');

const hasReflog = String.includes('@{');

const hasTrailingDot = String.endsWith('.');

export function isSafeRef(ref: string): boolean {
  if (!hasRefLength(ref) || hasControlCharacter(ref)) return false;

  if (hasUnsafeRefCharacter(ref) || hasTraversal(ref) || hasReflog(ref) || hasTrailingDot(ref)) return false;

  return Array.every(String.split(ref, '/'), (part) => part !== '' && part !== '.' && part !== '..');
}

const CHANGELOG_NAMES = ['changelog', 'changes', 'history'];

const CHANGELOG_EXTENSIONS = ['', 'md', 'markdown', 'txt', 'rst'];

const matchChangelog = String.match(/^([^.]+)(?:\.([^.]+))?$/);

const missingRank = Option.getOrElse(() => -1);

const rankBase = Num.multiply(Array.length(CHANGELOG_EXTENSIONS));

function changelogRank(entry: GithubEntry, directory: string): number {
  const expectedPath = directory ? String.concat(String.concat(directory, '/'), entry.name) : entry.name;

  if (entry.type !== 'file' || entry.path !== expectedPath) return -1;
  const parts = Option.getOrUndefined(matchChangelog(String.toLowerCase(entry.name)));
  const base = missingRank(Array.findFirstIndex(CHANGELOG_NAMES, (name) => name === (parts?.[1] ?? '')));
  const extension = missingRank(Array.findFirstIndex(CHANGELOG_EXTENSIONS, (name) => name === (parts?.[2] ?? '')));

  return Num.isLessThan(base, 0) || Num.isLessThan(extension, 0) ? -1 : Num.sum(rankBase(base), extension);
}

type ChangelogSelection = { entry: GithubEntry | undefined; rank: number };

export function chooseChangelog(entries: readonly GithubEntry[], directory: string): GithubEntry | undefined {
  const selection: ChangelogSelection = { entry: undefined, rank: Infinity };

  return Array.reduce(entries, selection, (selected, entry) => {
    const rank = changelogRank(entry, directory);

    if (Num.isGreaterThanOrEqualTo(rank, 0) && Num.isLessThan(rank, selected.rank)) {
      selected.rank = rank;
      selected.entry = entry;
    }

    return selected;
  }).entry;
}
