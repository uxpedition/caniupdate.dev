import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { Log, LogLevel, Miniflare, Response, type V4FetchHandler } from 'miniflare';

import {
  EVIDENCE_CACHE_ONLY_HEADER,
  EVIDENCE_CACHE_ONLY_VALUE,
} from '../../../shared/comparison/evidence/packageEvidence.defs';
import type { EvidenceRequest } from '../index';

type FixtureRequestHeaders = {
  'content-type': 'application/json';
  [EVIDENCE_CACHE_ONLY_HEADER]?: typeof EVIDENCE_CACHE_ONLY_VALUE;
};

const execFileAsync = promisify(execFile);

let bundle: Promise<Record<string, { type: 'esm'; contents: string }>> | undefined;

async function bundleEvidence() {
  const directory = await mkdtemp(join(tmpdir(), 'metadata-worker-bundle-'));

  try {
    await execFileAsync(process.execPath, [
      'node_modules/wrangler/bin/wrangler.js',
      'deploy',
      'workers/evidence/test/metadata.worker.ts',
      '--dry-run',
      '--config',
      'workers/evidence/wrangler.jsonc',
      '--env=',
      '--outdir',
      directory,
    ]);
    const modules: Record<string, { type: 'esm'; contents: string }> = {};

    for (const file of await readdir(directory)) {
      if (file.endsWith('.js'))
        modules[file] = { type: 'esm', contents: await readFile(join(directory, file), 'utf8') };
    }

    return modules;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Runs the production PackageEvidence class with a test-only cache-entry signal and a replaced HTTP provider. */
export async function openMetadataFixture(provider: V4FetchHandler, packageName = '@scope/example') {
  bundle ??= bundleEvidence();
  const modules = await bundle;
  const state = await mkdtemp(join(tmpdir(), 'metadata-worker-state-'));
  let cacheEntries = 0;
  const waiters = new Map<number, () => void>();

  const createRuntime = () =>
    new Miniflare({
      log: new Log(LogLevel.ERROR),
      resourcePersistencePath: state,
      unsafeInspectDurableObjects: true,
      workers: [
        {
          config: {
            name: 'metadata-test',
            compatibilityDate: '2026-09-25',
            compatibilityFlags: ['nodejs_compat'],
            manifest: { mainModule: 'metadata.worker.js', modules },
            env: {
              PACKAGE_EVIDENCE: { type: 'durable-object', worker: 'metadata-test', exportName: 'PackageEvidence' },
            },
            exports: { PackageEvidence: { type: 'durable-object', storage: 'sqlite' } },
          },
          dev: {
            outboundService: {
              type: 'fetcher',
              handler: (request, ...args) => {
                if (request.url !== 'https://metadata-fixture.invalid/cache-entered') return provider(request, ...args);
                cacheEntries += 1;
                waiters.get(cacheEntries)?.();
                waiters.delete(cacheEntries);

                return new Response('ok');
              },
            },
          },
        },
      ],
    });

  let runtime = createRuntime();

  return {
    async waitForCacheEntries(count: number) {
      if (cacheEntries >= count) return;
      const { promise, resolve } = Promise.withResolvers<void>();
      waiters.set(count, resolve);
      await promise;
    },
    async request(
      input: Pick<EvidenceRequest, 'packageName'> | EvidenceRequest = { packageName },
      path: '/metadata' | '/measurements' | '/briefing-evidence' | '/publication-times' = '/metadata',
      cacheOnly = false,
    ) {
      const namespace = await runtime.getDurableObjectNamespace('PACKAGE_EVIDENCE', 'metadata-test');

      const headers: FixtureRequestHeaders = { 'content-type': 'application/json' };

      if (cacheOnly) headers[EVIDENCE_CACHE_ONLY_HEADER] = EVIDENCE_CACHE_ONLY_VALUE;

      return namespace.get(namespace.idFromName(packageName)).fetch(`https://package-evidence${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(input),
      });
    },
    async storage() {
      return runtime.unsafeGetDurableObjectStorage('metadata-test', 'PackageEvidence', { name: packageName });
    },
    async restart() {
      await runtime.dispose();
      runtime = createRuntime();
    },
    async dispose() {
      try {
        await runtime.dispose();
      } finally {
        await rm(state, { recursive: true, force: true });
      }
    },
  };
}
