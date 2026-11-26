import { describe, expect, it } from 'vitest';

import { installCodeSegments } from './installCodePresentation';

describe('install code presentation', () => {
  it('preserves every character while highlighting JavaScript excerpts', () => {
    const excerpt = 'const value = "<script>"; // keep\nrun(value)';
    const segments = installCodeSegments('install.js', excerpt);
    expect(segments.map((segment) => segment.text).join('')).toBe(excerpt);
    expect(segments.filter((segment) => segment.kind === 'keyword').map((segment) => segment.text)).toEqual(['const']);
    expect(segments.filter((segment) => segment.kind === 'literal').map((segment) => segment.text)).toEqual([
      '"<script>"',
    ]);
  });

  it('keeps incomplete JavaScript and non-JavaScript excerpts as complete plain text', () => {
    for (const [path, excerpt] of [
      ['install.js', 'const value = "unfinished'],
      ['install.sh', 'echo "<script>"'],
    ] as const) {
      expect(installCodeSegments(path, excerpt)).toEqual([{ text: excerpt, kind: 'plain' }]);
    }
  });
});
