import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

import { Effect } from 'effect';
import { pack, type Header } from 'tar-stream';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RegistryVersionManifest } from '../../../shared/comparison/package/package.defs';
import { analyzeInstallScripts } from '../../comparison/installScripts/analyze';
import { getPackageTarball as inspectPackageTarball } from './tarball';

const getPackageTarball = (manifest: RegistryVersionManifest) =>
  inspectPackageTarball(manifest, (files, sources) => analyzeInstallScripts(manifest.scripts ?? {}, files, sources));

async function archive(
  entries: { name: string; body?: string | Uint8Array; type?: Header['type']; linkname?: string }[],
) {
  const output = pack();
  const chunks: Buffer[] = [];

  const reading = (async () => {
    for await (const chunk of output) {
      if (!Buffer.isBuffer(chunk)) throw new Error('Invalid fixture chunk');
      chunks.push(chunk);
    }
  })();

  for (const { body = '', ...header } of entries) output.entry(header, body);
  output.finalize();
  await reading;

  return gzipSync(Buffer.concat(chunks));
}

function manifest(body: Buffer, version = '1.0.0') {
  return {
    name: 'widget',
    version,
    dist: {
      tarball: `https://registry.npmjs.org/widget/-/widget-${version}.tgz`,
      shasum: createHash('sha1').update(body).digest('hex'),
      integrity: `sha512-${createHash('sha512').update(body).digest('base64')}`,
    },
  };
}

const respond = (body: Buffer) => new Response(new Uint8Array(body));

const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;

afterEach(() => {
  vi.unstubAllGlobals();
});

function getPair(from: RegistryVersionManifest, to: RegistryVersionManifest) {
  return Effect.all({ from: getPackageTarball(from), to: getPackageTarball(to) }, { concurrency: 2 });
}

describe('published tarball evidence', () => {
  it.each(['fetchPromise', 'responseValue', 'readPromise', 'cancelPromise'] as const)(
    'keeps verified archive evidence when native SDK instrumentation decorates %s',
    async (mode) => {
      const content = 'export const value = 42;';
      const body = await archive([{ name: 'package/index.js', body: content }]);
      const response = respond(body);
      const fetched = Promise.resolve(response);
      let thenReads = 0;

      const instrument = <Target extends object>(target: Target): Target => {
        Object.defineProperty(target, 'then', {
          configurable: true,
          get() {
            thenReads++;
            throw new Error('Unexpected native SDK then inspection');
          },
        });

        return target;
      };

      if (mode === 'fetchPromise') instrument(fetched);

      if (mode === 'responseValue') instrument(response);

      if (mode === 'readPromise' || mode === 'cancelPromise') {
        const stream = response.body;

        if (stream === null) throw new Error('The archive fixture must have a stream');
        const reader = stream.getReader();
        const read = reader.read.bind(reader);
        const cancel = reader.cancel.bind(reader);
        Object.defineProperty(reader, mode === 'readPromise' ? 'read' : 'cancel', {
          value: () => instrument(mode === 'readPromise' ? read() : cancel()),
        });
        Object.defineProperty(stream, 'getReader', { value: () => reader });
      }

      // Mock settlement tracking would itself observe the decorated Promise's then accessor.
      vi.stubGlobal('fetch', () => fetched);
      const result = await Effect.runPromise(getPackageTarball(manifest(body)));

      expect(result.status).toBe('available');
      expect(result.files).toEqual([
        {
          path: 'index.js',
          type: 'file',
          size: Buffer.byteLength(content),
          sha256: createHash('sha256').update(content).digest('hex'),
        },
      ]);
      expect(thenReads).toBe(0);
    },
  );

  it('keeps the verified inventory when install source exceeds its separate capture limit', async () => {
    const body = await archive([{ name: 'package/install.js', body: `/*${'x'.repeat(256 * 1024)}*/` }]);
    const metadata = { ...manifest(body), scripts: { postinstall: 'node install.js' } };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );
    const result = await Effect.runPromise(getPackageTarball(metadata));
    expect(result.status).toBe('available');
    expect(result.files).toEqual([expect.objectContaining({ path: 'install.js', size: 256 * 1024 + 4 })]);
    expect(result.installInspection.analysis.status).toBe('partial');
    expect(result.installInspection.analysis.findings).toEqual([]);
  });

  it('keeps an invalid-UTF8 install file as an analysis gap, not a failed archive', async () => {
    const body = await archive([{ name: 'package/install.js', body: Buffer.from([255, 254]) }]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );

    const result = await Effect.runPromise(
      getPackageTarball({ ...manifest(body), scripts: { install: 'node install.js' } }),
    );

    expect(result.status).toBe('available');
    expect(result.installInspection.analysis).toMatchObject({ status: 'partial', findings: [] });
  });

  it('reports install-time calls from shipped code without executing that code', async () => {
    const body = await archive([
      {
        name: 'package/install.js',
        body: 'const fs = require("node:fs");\nfs.writeFileSync("built.txt", "data");\nthrow new Error("never execute");',
      },
    ]);

    const metadata = { ...manifest(body), scripts: { postinstall: 'node install.js' } };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );
    const result = await Effect.runPromise(getPackageTarball(metadata));
    expect(result).toHaveProperty(
      'installInspection.analysis.findings',
      expect.arrayContaining([expect.objectContaining({ kind: 'file-write', path: 'install.js', line: 2 })]),
    );
  });

  it('starts both downloads before either finishes and inspects bytes without executing scripts', async () => {
    const body = await archive([
      { name: 'package/index.js', body: 'throw new Error("must not execute");' },
      { name: 'package/docs/CHANGELOG.md', body: '# Changes\nPublished fixes' },
    ]);

    const gate = Promise.withResolvers<void>();
    const started: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        started.push(String(url));
        await gate.promise;

        return respond(body);
      }),
    );
    const pending = Effect.runPromise(getPair(manifest(body), manifest(body, '2.0.0')));

    try {
      await vi.waitFor(() => expect(started).toHaveLength(2));
    } finally {
      gate.resolve();
    }

    const result = await pending;
    expect(result.from).toMatchObject({
      status: 'available',

      changelogs: [{ path: 'docs/CHANGELOG.md', body: '# Changes\nPublished fixes', truncated: false }],
    });
    expect(result.from.files).toContainEqual({
      path: 'index.js',
      type: 'file',
      size: 36,
      sha256: createHash('sha256').update('throw new Error("must not execute");').digest('hex'),
    });
    expect(result.to.files).toEqual(result.from.files);
  });

  it.each(['package', 'widget'])('inspects scoped packages rooted at %s with safe links', async (root) => {
    const body = await archive([
      { name: `${root}/`, type: 'directory' },
      { name: `${root}/index.d.ts`, body: 'export {};' },
      { name: `${root}/CHANGELOG.md`, body: 'Published fixes' },
      { name: `${root}/current`, type: 'symlink', linkname: 'index.d.ts' },
      { name: `${root}/copy`, type: 'link', linkname: `${root}/index.d.ts` },
    ]);

    const metadata = manifest(body);
    metadata.name = '@example/widget';
    metadata.dist.tarball = 'https://registry.npmjs.org/@example/widget/-/widget-1.0.0.tgz';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );

    const result = await Effect.runPromise(getPackageTarball(metadata));
    expect(result.status).toBe('available');
    expect(result.files).toContainEqual({
      path: 'index.d.ts',
      type: 'file',
      size: 10,
      sha256: createHash('sha256').update('export {};').digest('hex'),
    });
    expect(result.files).toContainEqual({
      path: 'copy',
      type: 'link',
      size: 0,
      sha256: null,
      linkTarget: `${root}/index.d.ts`,
    });
    expect(result.changelogs).toEqual([{ path: 'CHANGELOG.md', body: 'Published fixes', truncated: false }]);
  });

  it.each([
    [{ name: 'other/index.js' }],
    [{ name: 'widget/../escape' }],
    [{ name: 'widget//index.js' }],
    [{ name: '/widget/index.js' }],
    [{ name: 'widget/./index.js' }],
    [{ name: 'widget\\index.js' }],
    [{ name: 'widget/\u007findex.js' }],
    [{ name: 'widget', body: 'not a directory' }],
    [{ name: 'widget/a' }, { name: 'package/b' }],
    [{ name: 'widget/a' }, { name: 'widget/a' }],
    [{ name: 'widget/link', type: 'symlink' as const, linkname: '../package/outside' }],
    [{ name: 'widget/link', type: 'link' as const, linkname: 'package/outside' }],
    [{ name: 'widget/link', type: 'link' as const, linkname: 'widget/../escape' }],
    [{ name: 'widget/link', type: 'symlink' as const, linkname: '/widget/target' }],
    [{ name: 'widget/device', type: 'character-device' as const }],
  ])('rejects hostile or unsupported legacy-root layouts: %j', async (...entries) => {
    const body = await archive(entries);
    const metadata = manifest(body);
    metadata.name = '@example/widget';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );

    const result = await Effect.runPromise(getPackageTarball(metadata));
    expect(result).toMatchObject({ status: 'unavailable', files: [], changelogs: [] });
  });

  it('discards untrusted bytes on integrity mismatch while preserving the other version', async () => {
    const body = await archive([{ name: 'package/index.js', body: 'safe' }]);
    const bad = manifest(body);
    bad.dist.integrity = `sha512-${Buffer.alloc(64).toString('base64')}`;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );
    const result = await Effect.runPromise(getPair(bad, manifest(body, '2.0.0')));
    expect(result.from).toMatchObject({ status: 'unavailable', files: [], changelogs: [] });
    expect(result.to).toMatchObject({ status: 'available', files: [{ path: 'index.js', size: 4 }] });
  });

  it.each([
    [{ name: 'package/../escape', body: 'bad' }],
    [{ name: 'package/link', type: 'symlink' as const, linkname: '../../escape' }],
    [
      { name: 'package/a', body: 'one' },
      { name: 'package/a', body: 'two' },
    ],
  ])('rejects unsafe or ambiguous archive paths: %j', async (...entries) => {
    const body = await archive(entries);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );
    const result = await Effect.runPromise(getPackageTarball(manifest(body)));
    expect(result).toMatchObject({ status: 'unavailable', files: [] });
  });

  it('rejects non-registry URLs before making requests', async () => {
    const body = await archive([]);
    const bad = manifest(body);
    bad.dist.tarball = 'https://127.0.0.1/private';
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const result = await Effect.runPromise(getPackageTarball(bad));
    expect(result.status).toBe('unavailable');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects malformed archives even when their digest matches', async () => {
    const body = gzipSync(Buffer.from('not a tar archive'));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );
    const result = await Effect.runPromise(getPackageTarball(manifest(body)));
    expect(result).toMatchObject({ status: 'unavailable', files: [] });
  });

  it('rejects invalid gzip with a matching shasum promptly', async () => {
    const body = Buffer.from('not gzip');
    const original = manifest(body);
    const { tarball, shasum } = original.dist;
    const metadata = { ...original, dist: { tarball, shasum } };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );
    const result = await Effect.runPromise(getPackageTarball(metadata));
    expect(result).toMatchObject({ status: 'unavailable', files: [] });
  }, 2_000);

  it('rejects a bad tar header checksum despite matching registry integrity', async () => {
    const unpacked = gunzipSync(await archive([{ name: 'package/index.js', body: 'ok' }]));
    unpacked[0] = 0;
    const body = gzipSync(unpacked);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );
    const result = await Effect.runPromise(getPackageTarball(manifest(body)));
    expect(result).toMatchObject({ status: 'unavailable', files: [], changelogs: [] });
  });

  it('bounds decompression instead of trusting the compressed size', async () => {
    const body = gzipSync(Buffer.alloc(32 * 1024 * 1024 + 1));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );
    const result = await Effect.runPromise(getPackageTarball(manifest(body)));
    expect(result).toMatchObject({ status: 'unavailable', files: [] });
  });

  it('accepts an archive whose aggregate tar output is exactly 32 MiB', async () => {
    const payload = Buffer.alloc(MAX_ARCHIVE_BYTES - 1_536);
    const body = await archive([{ name: 'package/payload', body: payload }]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );
    const result = await Effect.runPromise(getPackageTarball(manifest(body)));
    expect(result.status).toBe('available');
    expect(result.files).toContainEqual({
      path: 'payload',
      type: 'file',
      size: payload.length,
      sha256: createHash('sha256').update(payload).digest('hex'),
    });
  });

  it('rejects aggregate decompression bombs even when each entry is individually bounded', async () => {
    const body = await archive([
      { name: 'package/first', body: Buffer.alloc(16 * 1024 * 1024) },
      { name: 'package/second', body: Buffer.alloc(16 * 1024 * 1024) },
    ]);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );
    const result = await Effect.runPromise(getPackageTarball(manifest(body)));
    expect(result).toMatchObject({ status: 'unavailable', files: [] });
  });

  it('cancels a streamed response when the actual download exceeds the limit', async () => {
    const body = await archive([]);
    let cancelled = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            new ReadableStream({
              pull(controller) {
                controller.enqueue(new Uint8Array(1024 * 1024));
              },
              cancel() {
                cancelled++;
              },
            }),
          ),
      ),
    );
    const result = await Effect.runPromise(getPackageTarball(manifest(body)));
    expect(result).toMatchObject({ status: 'unavailable', files: [] });
    expect(cancelled).toBe(1);
  });

  it('times out and aborts a stalled response body without discarding the successful version', async () => {
    const body = await archive([{ name: 'package/index.js', body: 'ok' }]);
    let aborted = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        if (String(url).includes('2.0.0')) return respond(body);

        return new Response(
          new ReadableStream({
            start(controller) {
              init.signal?.addEventListener(
                'abort',
                () => {
                  aborted = true;
                  controller.error(new Error('Aborted'));
                },
                { once: true },
              );
            },
          }),
        );
      }),
    );
    const result = await Effect.runPromise(getPair(manifest(body), manifest(body, '2.0.0')));
    expect(result.from.status).toBe('unavailable');
    expect(result.to.status).toBe('available');
    expect(aborted).toBe(true);
  }, 15_000);

  it('rejects excessive entry counts rather than returning an apparently complete inventory', async () => {
    const body = await archive(Array.from({ length: 10_001 }, (_, i) => ({ name: `package/${i}` })));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );
    const result = await Effect.runPromise(getPackageTarball(manifest(body)));
    expect(result).toMatchObject({ status: 'unavailable', files: [] });
  });

  it('inspects PAX long paths and records safe links without following them', async () => {
    const path = `docs/${'long-directory/'.repeat(20)}HISTORY`;

    const body = await archive([
      { name: `package/${path}`, body: 'Published history' },
      { name: 'package/current', type: 'symlink', linkname: path },
    ]);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );
    const result = await Effect.runPromise(getPackageTarball(manifest(body)));
    expect(result).toMatchObject({
      status: 'available',
      changelogs: [{ path, body: 'Published history', truncated: false }],
    });
    expect(result.files).toContainEqual({
      path: 'current',
      type: 'symlink',
      size: 0,
      sha256: null,
      linkTarget: path,
    });
  });

  it('marks truncated changelog text partial without dropping the file inventory', async () => {
    const body = await archive([{ name: 'package/HISTORY.txt', body: 'a'.repeat(256 * 1024 + 1) }]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respond(body)),
    );
    const result = await Effect.runPromise(getPackageTarball(manifest(body)));
    expect(result.status).toBe('partial');
    expect(result.changelogs[0]?.truncated).toBe(true);
    expect(result.changelogs[0]?.body).toHaveLength(256 * 1024);
    expect(result.files[0]?.size).toBe(256 * 1024 + 1);
  });
});
