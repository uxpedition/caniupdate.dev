import { describe, expect, it } from 'vitest';

import {
  compareSemver,
  createSemverAtLeastPredicate,
  isExactSemver,
  sortSemverDescendingInPlace,
} from './compareSemver';

describe('compareSemver', () => {
  it.each([
    ['3.0.0', '1.9.9', 2],
    ['1.12.0', '1.2.9', 10],
    ['1.0.12', '1.0.2', 10],
    ['1.0.0-12', '1.0.0-2', 10],
    ['1.0.0-2', '1.0.0-alpha', -1],
    ['1.0.0-alpha', '1.0.0-2', 1],
    ['1.0.0-alpha', '1.0.0-beta', -1],
    ['1.0.0-alpha', '1.0.0-alpha.1', -1],
    ['1.0.0-alpha.1', '1.0.0-alpha', 1],
    ['1.0.0', '1.0.0-rc.1', 1],
    ['1.0.0-rc.1', '1.0.0', -1],
    ['1.0.0+first', '1.0.0+second', 0],
    [' v1.0.0 ', '1.0.0', 0],
    ['1.0.0-01', '1.0.0-1', 0],
  ])('compares %s against %s with the existing precedence', (left, right, expected) => {
    expect(compareSemver(left, right)).toBe(expected);
  });

  it.each([
    ['pkg-2', 'pkg-10'],
    ['01.0.0', '1.0.0'],
    ['V1.0.0', '1.0.0'],
    ['1.0.0-', '1.0.0'],
  ])('uses numeric locale fallback for %s against %s', (left, right) => {
    expect(compareSemver(left, right)).toBe(left.localeCompare(right, undefined, { numeric: true }));
  });
});

describe('isExactSemver', () => {
  it.each([
    ['1.0.0', true],
    ['1.0.0-01+build', true],
    ['v1.0.0', false],
    [' 1.0.0 ', false],
    ['V1.0.0', false],
    ['01.0.0', false],
  ])('classifies direct registry input %j as %s', (value, expected) => {
    expect(isExactSemver(value)).toBe(expected);
  });
});

describe('sortSemverDescendingInPlace', () => {
  it('orders stable and prerelease versions by semver precedence', () => {
    const versions = ['1.9.0', '2.0.0-rc.2', '2.0.0', '1.10.0', '2.0.0-rc.10', '2.0.0-rc.1'];

    sortSemverDescendingInPlace(versions);

    expect(versions).toEqual(['2.0.0', '2.0.0-rc.10', '2.0.0-rc.2', '2.0.0-rc.1', '1.10.0', '1.9.0']);
  });

  it('retains input order when versions differ only by build metadata', () => {
    const versions = ['1.0.0+first', '1.0.0+second'];

    sortSemverDescendingInPlace(versions);

    expect(versions).toEqual(['1.0.0+first', '1.0.0+second']);
  });

  it('retains numeric locale ordering when version strings are not semver', () => {
    const versions = ['pkg-2', 'pkg-10', 'pkg-1'];

    sortSemverDescendingInPlace(versions);

    expect(versions).toEqual(['pkg-10', 'pkg-2', 'pkg-1']);
  });

  it('updates the caller-owned array and retains equivalent-version order', () => {
    const versions = ['1.0.0+first', ' v2.0.0 ', '1.0.0+second', 'v2.0.0+build'];
    const alias = versions;

    expect(sortSemverDescendingInPlace(versions)).toBeUndefined();
    expect(alias).toEqual([' v2.0.0 ', 'v2.0.0+build', '1.0.0+first', '1.0.0+second']);
  });
});

describe('createSemverAtLeastPredicate', () => {
  it('uses semver precedence against a fixed lower bound', () => {
    const isAtLeast = createSemverAtLeastPredicate('2.0.0');

    expect(isAtLeast('2.0.0')).toBe(true);
    expect(isAtLeast('2.0.1')).toBe(true);
    expect(isAtLeast('2.0.0-rc.10')).toBe(false);
  });

  it('retains numeric locale comparison when the lower bound is not semver', () => {
    const isAtLeast = createSemverAtLeastPredicate('pkg-2');

    expect(isAtLeast('pkg-10')).toBe(true);
    expect(isAtLeast('pkg-1')).toBe(false);
  });

  it('keeps prerelease ordering and build ties for a normalized fixed minimum', () => {
    const isAtLeast = createSemverAtLeastPredicate(' v2.0.0-rc.2+minimum ');

    expect(isAtLeast('2.0.0-rc.1')).toBe(false);
    expect(isAtLeast('2.0.0-rc.2+candidate')).toBe(true);
    expect(isAtLeast('2.0.0-rc.10')).toBe(true);
    expect(isAtLeast('2.0.0')).toBe(true);
  });
});
