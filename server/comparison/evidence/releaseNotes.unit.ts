import { Effect, Schema } from 'effect';
import { HttpClient, HttpClientResponse } from 'effect/http';
import { describe, expect, it } from 'vitest';

import { isSafeRef } from './_internals/releaseSelection';
import { getPackageReleaseNotes } from './releaseNotes';

type ManifestOptions = {
  repository?: string | { type?: string; url: string; directory?: string } | null;
  gitHead?: string;
};

type TestManifest = {
  name: string;
  version: string;
  dist: { tarball: string; shasum: string };
  repository?: string | { type?: string; url: string; directory?: string } | null;
  gitHead?: string;
};

const manifest = (version: string, options: ManifestOptions = {}): TestManifest => ({
  name: 'widget',
  version,
  dist: { tarball: `https://registry.npmjs.org/widget/-/widget-${version}.tgz`, shasum: 'abc' },
  ...options,
});

type ReleaseOptions = {
  readonly name?: string | null;
  readonly body?: string | null;
  readonly draft?: boolean;
  readonly prerelease?: boolean;
};

const release = (tag: string, options: ReleaseOptions = {}) => ({
  tag_name: tag,
  name: options.name === undefined ? tag : options.name,
  body: options.body === undefined ? `Notes for ${tag}` : options.body,
  html_url: `https://github.com/acme/widgets/releases/tag/${encodeURIComponent(tag)}`,
  draft: options.draft ?? false,
  prerelease: options.prerelease ?? false,
});

function run(from: TestManifest, to: TestManifest, responses: (request: Request) => Response, packageName = 'widget') {
  const calls: string[] = [];

  const client = HttpClient.make((request) => {
    calls.push(request.url);

    return Effect.succeed(
      HttpClientResponse.fromWeb(request, responses(new Request(request.url, { method: request.method }))),
    );
  });

  return {
    calls,
    result: Effect.runPromise(
      getPackageReleaseNotes(packageName, from, to).pipe(Effect.provideService(HttpClient.HttpClient, client)),
    ),
  };
}

function releaseAndChangelogResponses(releases: Schema.Json, changelog: string | Response = '# Changelog\n') {
  return (request: Request) => {
    const url = new URL(request.url);

    if (url.pathname.endsWith('/releases')) return Response.json(releases);

    if (url.pathname === '/contents' || url.pathname.includes('/contents/')) {
      if (url.pathname.endsWith('/CHANGELOG.md') || url.pathname.endsWith('/changelog.md')) {
        return changelog instanceof Response ? changelog : new Response(changelog);
      }

      const directory = decodeURIComponent(url.pathname.split('/contents/')[1] ?? '');

      return Response.json([
        { name: 'CHANGELOG.md', path: `${directory ? `${directory}/` : ''}CHANGELOG.md`, type: 'file' },
      ]);
    }

    return Response.json({ message: 'Not Found' }, { status: 404 });
  };
}

describe('fallback ref bounds', () => {
  it.each([
    ['a'.repeat(512), true],
    ['a'.repeat(513), false],
    ['😀'.repeat(256), true],
    [`${'😀'.repeat(256)}x`, false],
  ])('checks the UTF-16 length of %j', (ref, expected) => {
    expect(isSafeRef(ref)).toBe(expected);
  });
});

describe('getPackageReleaseNotes', () => {
  it('excludes a release whose upper-bound prerelease comparison overflows to NaN', async () => {
    const target = `1.0.0-${'9'.repeat(350)}`;
    const repository = 'https://github.com/acme/widgets';

    const { result } = run(
      manifest('0.0.0', { repository }),
      manifest(target, { repository, gitHead: 'a'.repeat(40) }),
      releaseAndChangelogResponses([release('v0.1.0'), release(`v${target}`, { prerelease: true })]),
    );

    expect((await result).releases.map(({ version }) => version)).toEqual(['0.1.0']);
  });

  it('matches the semver interval, keeps prereleases, excludes drafts, and reads a gitHead-pinned changelog', async () => {
    const { calls, result } = run(
      manifest('1.0.0', {
        repository: { type: 'git', url: 'git+https://github.com/Acme/Widgets.git' },
      }),
      manifest('1.2.0', {
        repository: { type: 'git', url: 'ssh://git@github.com/acme/widgets.git' },
        gitHead: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      }),
      releaseAndChangelogResponses([
        release('v1.0.0'),
        release('v1.1.0', { name: null, body: 'A\nfull\nbody' }),
        release('v1.2.0-beta.1', { prerelease: true }),
        release('v1.2.0', { draft: true }),
        release('v1.3.0'),
      ]),
    );

    await expect(result).resolves.toEqual({
      status: 'available',
      reasons: [],
      releases: [
        {
          version: '1.1.0',
          tag: 'v1.1.0',
          name: null,
          body: 'A\nfull\nbody',
          url: 'https://github.com/acme/widgets/releases/tag/v1.1.0',
        },
        {
          version: '1.2.0-beta.1',
          tag: 'v1.2.0-beta.1',
          name: 'v1.2.0-beta.1',
          body: 'Notes for v1.2.0-beta.1',
          url: 'https://github.com/acme/widgets/releases/tag/v1.2.0-beta.1',
        },
      ],
      changelog: {
        body: '# Changelog\n',
        url: 'https://github.com/acme/widgets/blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/CHANGELOG.md',
        path: 'CHANGELOG.md',
        ref: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      },
    });
    expect(calls).toHaveLength(3);
    expect(calls.some((url) => url.includes('/repos/acme/widgets/releases'))).toBe(true);
    expect(
      calls
        .filter((url) => url.includes('/contents/'))
        .every((url) => url.includes('ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')),
    ).toBe(true);
  });

  it('retains duplicate semver matches in listing order within ascending precedence ties', async () => {
    const repository = 'https://github.com/acme/widgets';
    const from = Object.freeze(manifest('1.0.0', { repository }));

    const to = Object.freeze(manifest('1.2.0', { repository, gitHead: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }));

    const { result } = run(
      from,
      to,
      releaseAndChangelogResponses([
        release('v1.2.0'),
        release('widget@1.1.0+second'),
        release('1.1.0'),
        release('v1.1.0+first'),
        release('1.1.0'),
        release('1.2.0-beta.1', { prerelease: true }),
        release('V1.1.0'),
        release('other@1.1.0'),
        release('vv1.1.0'),
        release(' 1.1.0'),
      ]),
    );

    const notes = await result;

    expect(notes.status).toBe('available');
    expect(notes.releases.map(({ tag }) => tag)).toEqual([
      'widget@1.1.0+second',
      '1.1.0',
      'v1.1.0+first',
      '1.1.0',
      '1.2.0-beta.1',
      'v1.2.0',
    ]);
  });

  it('keeps null names and untrimmed blank prose while marking the listing partial', async () => {
    const repository = 'https://github.com/acme/widgets';

    const { result } = run(
      manifest('1.0.0', { repository }),
      manifest('1.2.0', { repository, gitHead: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
      releaseAndChangelogResponses([
        release('1.1.0', { name: null, body: null }),
        release('v1.1.0', { body: ' \t\r\n' }),
        release('1.2.0', { body: '' }),
      ]),
    );

    const notes = await result;

    expect(notes.status).toBe('partial');
    expect(notes.releases.map(({ name, body }) => ({ name, body }))).toEqual([
      { name: null, body: '' },
      { name: 'v1.1.0', body: ' \t\r\n' },
      { name: '1.2.0', body: '' },
    ]);
    expect(notes.changelog?.body).toBe('# Changelog\n');
  });

  it('keeps useful pinned changelog evidence when the release listing fails without leaking its response', async () => {
    const repository = 'https://github.com/acme/widgets';
    const respond = releaseAndChangelogResponses([], '## 1.2.0\nUpdate the adapter.');

    const { result } = run(
      manifest('1.0.0', { repository }),
      manifest('1.2.0', { repository, gitHead: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
      (request) =>
        new URL(request.url).pathname.endsWith('/releases')
          ? new Response('private provider response', { status: 503 })
          : respond(request),
    );

    const notes = await result;

    expect(notes.status).toBe('partial');
    expect(notes.releases).toEqual([]);
    expect(notes.changelog?.body).toBe('## 1.2.0\nUpdate the adapter.');
    expect(notes.reasons).toEqual(['GitHub releases request failed']);
    expect(JSON.stringify(notes)).not.toContain('private provider response');
  });

  it('requires package-specific release tags and never substitutes a repository changelog for a monorepo package', async () => {
    const packageName = '@scope/widget';

    const { calls, result } = run(
      manifest('1.0.0', {
        repository: { url: 'github:acme/widgets', directory: 'packages/widget' },
      }),
      manifest('1.2.0', {
        repository: { type: 'git', url: 'https://github.com/acme/widgets.git', directory: 'packages/widget' },
        gitHead: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      }),
      releaseAndChangelogResponses([release('v1.1.0'), release('@scope/widget@1.1.0'), release('@scope/widget@1.2.0')]),
      packageName,
    );

    await expect(result).resolves.toMatchObject({
      status: 'available',
      releases: [
        { version: '1.1.0', tag: '@scope/widget@1.1.0' },
        { version: '1.2.0', tag: '@scope/widget@1.2.0' },
      ],
      changelog: {
        path: 'packages/widget/CHANGELOG.md',
        ref: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      },
    });
    expect(
      calls.some((url) => url.includes('/contents/packages/widget?ref=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')),
    ).toBe(true);
    expect(calls.some((url) => url.includes('/contents/CHANGELOG.md?'))).toBe(false);
  });

  it('uses a uniquely matching target release tag as the changelog ref when gitHead is absent', async () => {
    const { calls, result } = run(
      manifest('1.0.0', { repository: 'owner/widgets' }),
      manifest('1.1.0', { repository: 'git://github.com/owner/widgets.git' }),
      releaseAndChangelogResponses([release('1.1.0')]),
    );

    await expect(result).resolves.toMatchObject({
      status: 'available',
      releases: [{ version: '1.1.0', tag: '1.1.0' }],
      changelog: { ref: '1.1.0', path: 'CHANGELOG.md' },
    });
    expect(calls.some((url) => url.includes('/contents/?ref=1.1.0'))).toBe(true);
    expect(calls.some((url) => url.includes('/contents/CHANGELOG.md?ref=1.1.0'))).toBe(true);
  });

  it('uses a bare monorepo target tag only for a changelog verified by the package manifest at that tag', async () => {
    const repository = { url: 'https://github.com/acme/widgets', directory: 'packages/widget' };
    const responses = releaseAndChangelogResponses([release('v1.1.0')], '## 1.1.0\nUse the new adapter.');

    const { result } = run(manifest('1.0.0', { repository }), manifest('1.1.0', { repository }), (request) => {
      const url = new URL(request.url);

      if (url.pathname.includes('/contents/') && url.searchParams.get('ref') !== 'v1.1.0') {
        return new Response('unpinned request', { status: 400 });
      }

      if (url.pathname.endsWith('/contents/packages/widget/package.json')) {
        return Response.json({ name: 'widget', version: '1.1.0' });
      }

      return responses(request);
    });

    await expect(result).resolves.toMatchObject({
      status: 'partial',
      releases: [],
      changelog: { path: 'packages/widget/CHANGELOG.md', ref: 'v1.1.0', body: '## 1.1.0\nUse the new adapter.' },
    });
  });

  it.each([
    ['another package', JSON.stringify({ name: 'other', version: '1.1.0' }), 200],
    ['another version', JSON.stringify({ name: 'widget', version: '1.0.0' }), 200],
    ['malformed JSON', '{', 200],
    ['unavailable manifest', 'unavailable', 503],
  ])('does not attribute a monorepo changelog with %s at the target tag', async (_label, body, status) => {
    const repository = { url: 'https://github.com/acme/widgets', directory: 'packages/widget' };
    const responses = releaseAndChangelogResponses([release('v1.1.0')], 'Unrelated changes.');

    const { result } = run(manifest('1.0.0', { repository }), manifest('1.1.0', { repository }), (request) =>
      new URL(request.url).pathname.endsWith('/package.json') ? new Response(body, { status }) : responses(request),
    );

    await expect(result).resolves.toMatchObject({ status: 'partial', releases: [], changelog: null });
  });

  it('does not choose between ambiguous bare target tags in a monorepo', async () => {
    const repository = { url: 'https://github.com/acme/widgets', directory: 'packages/widget' };
    const responses = releaseAndChangelogResponses([release('v1.1.0'), release('1.1.0')], 'Ambiguous changes.');

    const { result } = run(manifest('1.0.0', { repository }), manifest('1.1.0', { repository }), (request) =>
      new URL(request.url).pathname.endsWith('/package.json')
        ? Response.json({ name: 'widget', version: '1.1.0' })
        : responses(request),
    );

    await expect(result).resolves.toMatchObject({ status: 'partial', releases: [], changelog: null });
  });

  it('keeps the first equal-rank changelog and rejects higher-priority entries outside its directory', async () => {
    const repository = 'https://github.com/acme/widgets';

    const { calls, result } = run(
      manifest('1.0.0', { repository }),
      manifest('1.1.0', { repository, gitHead: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
      (request) => {
        const url = new URL(request.url);

        if (url.pathname.endsWith('/releases')) return Response.json([release('1.1.0')]);

        if (url.pathname.endsWith('/contents/'))
          return Response.json([
            { name: 'CHANGELOG', path: 'elsewhere/CHANGELOG', type: 'file' },
            { name: 'CHANGELOG', path: 'CHANGELOG', type: 'dir' },
            { name: 'changelog.md', path: 'changelog.md', type: 'file' },
            { name: 'CHANGELOG.md', path: 'CHANGELOG.md', type: 'file' },
          ]);

        return new Response(url.pathname.endsWith('/changelog.md') ? 'First changelog' : 'Wrong changelog');
      },
    );

    expect((await result).changelog).toEqual({
      body: 'First changelog',
      url: 'https://github.com/acme/widgets/blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/changelog.md',
      path: 'changelog.md',
      ref: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    });
    expect(calls.some((url) => url.includes('/contents/CHANGELOG.md'))).toBe(false);
  });

  it('refuses ambiguous package tags instead of falling back to a verifiable bare monorepo tag', async () => {
    const repository = { url: 'https://github.com/acme/widgets', directory: 'packages/widget' };

    const { calls, result } = run(
      manifest('1.0.0', { repository }),
      manifest('1.1.0', { repository }),
      releaseAndChangelogResponses([release('v1.1.0'), release('widget@1.1.0+first'), release('widget@1.1.0+second')]),
    );

    const notes = await result;

    expect(notes.releases.map(({ tag }) => tag)).toEqual(['widget@1.1.0+first', 'widget@1.1.0+second']);
    expect(notes.changelog).toBeNull();
    expect(notes.reasons).toEqual(['no unambiguous pinned target ref is available for the changelog']);
    expect(calls).toEqual(['https://api.github.com/repos/acme/widgets/releases?page=1&per_page=100']);
  });

  it('returns unavailable without making GitHub calls for unsupported hosts or mismatched repositories', async () => {
    const noCalls = () => new Response('unexpected', { status: 500 });

    const unsupported = run(
      manifest('1.0.0', { repository: 'https://gitlab.com/acme/widgets.git' }),
      manifest('1.1.0', { repository: 'https://gitlab.com/acme/widgets.git' }),
      noCalls,
    );

    await expect(unsupported.result).resolves.toMatchObject({ status: 'unavailable', releases: [], changelog: null });
    expect(unsupported.calls).toEqual([]);
    expect((await unsupported.result).reasons.join(' ')).toMatch(/unsupported/i);

    const mismatched = run(
      manifest('1.0.0', { repository: 'https://github.com/acme/widgets.git' }),
      manifest('1.1.0', { repository: 'https://github.com/acme/other.git' }),
      noCalls,
    );

    await expect(mismatched.result).resolves.toMatchObject({ status: 'unavailable', releases: [], changelog: null });
    expect(mismatched.calls).toEqual([]);
  });

  it.each([
    ['packages//widget', 'unsafe repository directory or traversal'],
    ['packages/./widget', 'unsafe repository directory or traversal'],
    ['packages/widget/', 'unsafe repository directory or traversal'],
    ['/packages/widget', 'unsafe repository directory or traversal'],
    [' packages/widget', 'unsafe repository directory or traversal'],
    ['packages/widget\u007f', 'unsafe repository directory or traversal'],
    ['packages/widget\u001f', 'unsafe repository directory or traversal'],
    ['packages/%77idget', 'unsafe repository directory or traversal'],
  ])('rejects directory %j before attempting to parse its invalid URL', async (directory, reason) => {
    const repository = { url: 'not a URL', directory };

    const { calls, result } = run(
      manifest('1.0.0', { repository }),
      manifest('1.1.0', { repository: 'https://gitlab.com/acme/widgets' }),
      () => new Response('unexpected', { status: 500 }),
    );

    await expect(result).resolves.toEqual({ status: 'unavailable', reasons: [reason], releases: [], changelog: null });
    expect(calls).toEqual([]);
  });

  it('normalizes both manifests in source-target order before selecting the source failure', async () => {
    const observed: string[] = [];

    const from = Object.freeze({
      ...manifest('1.0.0'),
      get repository() {
        observed.push('source');

        return null;
      },
    });

    const to = Object.freeze({
      ...manifest('1.1.0'),
      get repository() {
        observed.push('target');

        return 'https://gitlab.com/acme/widgets';
      },
    });

    const { calls, result } = run(from, to, () => new Response('unexpected', { status: 500 }));

    await expect(result).resolves.toEqual({
      status: 'unavailable',
      reasons: ['missing repository metadata'],
      releases: [],
      changelog: null,
    });
    expect(observed[0]).toBe('source');
    expect(observed.indexOf('target')).toBeGreaterThan(observed.lastIndexOf('source'));
    expect(calls).toEqual([]);
  });

  it('admits username-only URLs, case-sensitive git suffixes and non-ASCII directory controls', async () => {
    const repository = {
      type: 'GiThUb',
      url: 'https://username@WWW.GITHUB.COM/AcMe/Widgets.GIT',
      directory: 'packages/\u0085widget',
    };

    const { calls, result } = run(
      manifest('1.0.0', { repository }),
      manifest('1.1.0', { repository, gitHead: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
      releaseAndChangelogResponses([release('widget@1.1.0')]),
    );

    await expect(result).resolves.toMatchObject({
      status: 'available',
      changelog: { path: 'packages/\u0085widget/CHANGELOG.md' },
    });
    expect(calls).toEqual([
      'https://api.github.com/repos/acme/widgets.git/releases?page=1&per_page=100',
      'https://api.github.com/repos/acme/widgets.git/contents/packages/%C2%85widget?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'https://api.github.com/repos/acme/widgets.git/contents/packages/%C2%85widget/CHANGELOG.md?ref=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    ]);
  });

  it('isolates changelog failures and reports truncated release pagination as partial evidence', async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => release(index === 0 ? '1.1.0' : `2.${index}.0`));

    const { calls, result } = run(
      manifest('1.0.0', {
        repository: 'https://github.com/acme/widgets',
        gitHead: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      }),
      manifest('1.1.0', {
        repository: 'https://github.com/acme/widgets',
        gitHead: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      }),
      (request) => {
        const url = new URL(request.url);

        if (url.pathname.endsWith('/releases')) {
          return url.searchParams.get('page') === '1'
            ? Response.json(firstPage, {
                headers: {
                  link: '<https://api.github.com/repos/acme/widgets/releases?page=2&per_page=100>; rel="next"',
                },
              })
            : Response.json({ message: 'rate limited' }, { status: 429 });
        }

        if (url.pathname.endsWith('/CHANGELOG.md')) return new Response('unavailable', { status: 503 });

        return Response.json([{ name: 'CHANGELOG.md', path: 'CHANGELOG.md', type: 'file' }]);
      },
    );

    await expect(result).resolves.toMatchObject({
      status: 'partial',
      releases: [{ version: '1.1.0', tag: '1.1.0' }],
      changelog: null,
    });
    expect((await result).reasons.join(' ')).toMatch(/pagination|changelog|request/i);
    expect(calls.filter((url) => url.includes('/releases'))).toHaveLength(2);
  });

  it('rejects traversal directories and unsafe refs before requesting GitHub', async () => {
    const traversal = run(
      manifest('1.0.0', { repository: { url: 'https://github.com/acme/widgets', directory: 'packages/../widget' } }),
      manifest('1.1.0', {
        repository: { url: 'https://github.com/acme/widgets', directory: 'packages/../widget' },
        gitHead: 'safe',
      }),
      () => new Response('unexpected', { status: 500 }),
    );

    await expect(traversal.result).resolves.toMatchObject({ status: 'unavailable', releases: [], changelog: null });
    expect(traversal.calls).toEqual([]);
    expect((await traversal.result).reasons.join(' ')).toMatch(/traversal|unsafe/i);

    const unsafeRef = run(
      manifest('1.0.0', { repository: 'https://github.com/acme/widgets' }),
      manifest('1.1.0', { repository: 'https://github.com/acme/widgets', gitHead: 'release/../main' }),
      () => new Response('unexpected', { status: 500 }),
    );

    await expect(unsafeRef.result).resolves.toMatchObject({ status: 'unavailable', releases: [], changelog: null });
    expect(unsafeRef.calls.filter((url) => url.includes('/releases'))).toHaveLength(1);
    expect(unsafeRef.calls.some((url) => url.includes('/contents/'))).toBe(false);
    expect((await unsafeRef.result).reasons.join(' ')).toMatch(/unsafe|pinned/i);
  });
});
