import {
  EVIDENCE_CACHE_ONLY_HEADER,
  EVIDENCE_CACHE_ONLY_VALUE,
} from '../../../shared/comparison/evidence/packageEvidence.defs.ts';
import { toPackageVersion } from '../../../shared/comparison/package/package.defs.ts';
import { reviewManifest } from './comparisonUiFixture.ts';

/** Private binding fixtures: no providers, queue, job namespace, or paid inference. */
// This unbundled Miniflare fixture cannot resolve Effect imports; the real frontend still decodes every response.
export const measurementSsrFixture = `
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';

const counts = { measurements: 0, publicationTimes: 0, evidence: 0, reads: 0, submissions: 0 };
const optionalGate = Promise.withResolvers();
const reviewFrom = ${JSON.stringify(toPackageVersion(reviewManifest('review-fixture', '1.0.0')))};
const reviewTo = ${JSON.stringify(toPackageVersion(reviewManifest('review-fixture', '2.0.0')))};
const delay = () => {
  const { promise, resolve } = Promise.withResolvers();
  setTimeout(resolve, 30000);
  return promise;
};
const advisory = { id: 'GHSA-review-0001', url: 'https://osv.dev/vulnerability/GHSA-review-0001',
  detailsStatus: 'available', summary: 'A fictional advisory with a deliberately long summary for evidence review.',
  aliases: ['CVE-2026-00001'], modified: '2026-10-17T00:00:00.000Z' };
const group = { ids: [advisory.id], aliases: advisory.aliases, from: [advisory], to: [] };
const scriptPath = 'scripts/a-very-long-install-script-for-reviewing-wrapped-content.js';
const reviewAnalysis = {
  status: 'available', reasons: [], uninspectedPackages: [],
  scripts: [{ name: 'install', command: 'node ./' + scriptPath + ' --verify --verbose', origin: 'declared', files: [scriptPath] }],
  findings: [{ script: 'install', kind: 'file-read', path: scriptPath, line: 12, endLine: 12,
    excerpt: 'const configuration = readFileSync("./configuration/with/a/long/path/for/review.json", "utf8");',
    detail: 'Reads a local configuration file during installation.' }],
};
const richDeclarations = (release) => release === '1.0.0' || release === '6.0.3' ? reviewFrom : reviewTo;
const size = (from, to, status = 'available') => ({
  status, from, to, delta: status === 'available' ? to - from : null,
  percent: status === 'available' ? (to - from) / from * 100 : null,
  reasons: status === 'available' ? [] : ['Fixture provider unavailable'],
});
const version = (name, release, bytes, partial, advisoryStatus = 'available', rich = false) => ({
  dist: { tarball: 'https://registry.npmjs.org/fixture.tgz' },
  licenses: [], deprecated: false, engines: {}, dependencies: {}, peerDependencies: {},
  optionalDependencies: {}, optionalPeers: [], installScripts: [], installScriptCommands: {}, moduleFormat: {},
  ...(rich ? richDeclarations(release) : {}),
  name, version: release,
  bundledTypes: { status: partial ? 'partial' : 'available', matchedTargetCount: rich ? 3 : 0 },
  installAnalysis: rich ? reviewAnalysis : { status: partial ? 'partial' : 'available', reasons: [], uninspectedPackages: [], scripts: [], findings: [] },
  vulnerabilities: advisoryStatus === 'partial' ? { status: 'partial', count: 1, advisories: [advisory] }
    : advisoryStatus === 'found' ? { status: 'available', count: 1, advisories: [advisory] }
    : advisoryStatus === 'unavailable' ? { status: 'unavailable', count: null, advisories: [] }
    : { status: 'available', count: 0, advisories: [] },
  bundleSize: { provider: 'bundlephobia', status: 'available', name, version: release,
    url: 'https://bundlephobia.com/package/' + name + '@' + release,
    size: bytes, gzip: bytes / 2, retrievedAt: '2026-10-18T10:00:00.000Z' },
  tarball: { status: partial ? 'partial' : 'available', reasons: partial ? ['Fixture archive incomplete'] : [],
    url: 'https://registry.npmjs.org/fixture.tgz', fileCount: rich ? 24 : 3, changelogCount: rich ? 1 : 0 },
});
export class Evidence extends DurableObject {
  async fetch(request) {
    const identity = await request.json();
    if (new URL(request.url).pathname === '/metadata') {
      const reviewed = identity.packageName === 'typescript';
      return Response.json({ name: identity.packageName, modified: '2026-10-01T00:00:00.000Z',
        distTags: reviewed ? { latest: '7.0.2', previous: '6.0.3' } : { latest: '2.0.0', next: '3.0.0-beta.1' },
        versions: reviewed ? ['7.0.2', '6.0.3'] : ['3.0.0', '3.0.0-beta.1', '2.0.0', '1.0.0'],
        latestRelease: { version: reviewed ? '7.0.2' : '2.0.0' } });
    }
    const { packageName, from, to } = identity;
    if (new URL(request.url).pathname === '/publication-times') {
      counts.publicationTimes++;
      if (this.env.MODE === 'loading') await delay();
      if (this.env.MODE === 'unavailable') return new Response('private-provider-marker', { status: 503 });
      if (this.env.MODE === 'dates-unavailable') return Response.json({ packageName, from: { version: from, status: 'unavailable' }, to: { version: to, status: 'unavailable' } });
      const fromSide = { version: from, status: 'available', publishedAt: '2020-01-02T00:00:00.000Z' };
      const toSide = { version: to, status: 'available', publishedAt: '2022-03-04T00:00:00.000Z' };
      if (this.env.MODE === 'dates-malformed') return Response.json({ packageName, from: { ...fromSide, publishedAt: 'invalid' }, to: toSide });
      if ((this.env.MODE === 'partial' || this.env.MODE === 'review-partial') && from !== to) return Response.json({ packageName, from: fromSide, to: { version: to, status: 'unavailable' } });
      return Response.json({ packageName, from: fromSide, to: from === to ? { ...fromSide, version: to } : toSide });
    }
    if (new URL(request.url).pathname === '/briefing-evidence') {
      counts.evidence++;
      if (this.env.MODE === 'cold' && request.headers.get(${JSON.stringify(EVIDENCE_CACHE_ONLY_HEADER)}) === ${JSON.stringify(EVIDENCE_CACHE_ONLY_VALUE)}) return new Response(null, { status: 204 });
      if (this.env.MODE === 'slow') await optionalGate.promise;
      return Response.json({ ...identity, sources: [], gaps: [] });
    }
    counts.measurements++;
    if (this.env.MODE === 'cold' && request.headers.get(${JSON.stringify(EVIDENCE_CACHE_ONLY_HEADER)}) === ${JSON.stringify(EVIDENCE_CACHE_ONLY_VALUE)}) return new Response(null, { status: 204 });
    if (this.env.MODE === 'slow') await optionalGate.promise;
    if (this.env.MODE === 'loading') await delay();
    if (this.env.MODE === 'unavailable') return new Response('private-provider-marker', { status: 503 });
    const partial = this.env.MODE === 'partial' || this.env.MODE === 'review-partial';
    const rich = ['populated', 'long', 'review-partial', 'loading'].includes(this.env.MODE);
    return Response.json({ packageName,
      from: version(packageName, from, 12340, partial, partial ? 'unavailable' : this.env.MODE === 'populated' ? 'found' : 'available', rich),
      to: version(packageName, to, 24680, partial, this.env.MODE === 'review-partial' ? 'partial' : partial ? 'unavailable' : 'available', rich),
      comparison: {
        installImplementation: { status: partial ? 'partial' : 'available', changedFiles: [] },
        sizes: { unpacked: { ...size(10000, 20000), sources: { from: 'registry', to: 'registry' } },
          bundle: { provider: 'bundlephobia', methodology: 'provider-estimate',
            minified: size(12340, 24680), gzip: size(6170, 12340) } },
        advisories: { status: partial ? (this.env.MODE === 'review-partial' ? 'partial' : 'unavailable') : 'available',
          coverage: { from: partial ? 'unavailable' : 'available',
            to: this.env.MODE === 'review-partial' ? 'partial' : partial ? 'unavailable' : 'available' },
          reasons: partial ? ['Fixture advisory coverage incomplete'] : [],
          fromOnly: this.env.MODE === 'populated' ? [group] : [], both: [], toOnly: [],
          uncertain: this.env.MODE === 'review-partial' ? [{ ...group, from: [], to: [advisory] }] : [] },
      },
    });
  }
}
export class Briefing extends WorkerEntrypoint {
  async read({ packageName, from, to }) {
    counts.reads++;
    if (this.env.MODE === 'read-error' || this.env.MODE === 'review-partial') throw new Error('private-provider-marker');
    const identity = { packageName, from, to };
    return ['stored', 'populated', 'long'].includes(this.env.MODE) ? { ...identity, status: 'available', briefing: {
      status: 'available', model: 'fixture',
      bullets: this.env.MODE === 'stored'
        ? [{ kind: 'change', basis: 'fact', text: 'Stored fixture interpretation.', evidenceNumbers: [0] }]
        : [{ kind: 'change', basis: 'fact', text: 'Review the declared public paths before updating.', evidenceNumbers: [0] },
          { kind: 'coverage', basis: 'inference', text: 'Check the available evidence against your own usage.', evidenceNumbers: [1] }],
      sources: this.env.MODE === 'stored'
        ? [{ number: 0, id: 'fixture', kind: 'fact', label: 'Fixture source', urls: [], text: 'Fixture evidence.' }]
        : [{ number: 0, id: 'comparison.types', kind: 'fact', label: 'Declared types', urls: [], text: 'Type entry points are declarations.' },
          { number: 1, id: 'review.coverage', kind: 'coverage', label: 'Fixture coverage', urls: [], text: 'The fixture does not establish compatibility.' }],
    } } : { ...identity, status: 'missing' };
  }
  async submit() {
    counts.submissions++;
    if (this.env.MODE === 'loading') await delay();
    throw new Error('GET must never submit');
  }
}
export default { fetch(request) {
  if (new URL(request.url).pathname === '/release-optional') optionalGate.resolve();
  return Response.json(counts);
} };
`;

type FixtureBindings = {
  PACKAGE_EVIDENCE?: { type: 'durable-object'; worker: 'measurement-ssr-fixture'; exportName: 'Evidence' };
  BRIEFING_SERVICE?: { type: 'worker'; worker: 'measurement-ssr-fixture'; exportName: 'Briefing' };
};

export const measurementSsrBindings = (mode: string | undefined): FixtureBindings => {
  if (mode === undefined) return {};

  return {
    PACKAGE_EVIDENCE: { type: 'durable-object' as const, worker: 'measurement-ssr-fixture', exportName: 'Evidence' },
    BRIEFING_SERVICE: { type: 'worker' as const, worker: 'measurement-ssr-fixture', exportName: 'Briefing' },
  };
};

export const measurementSsrWorker = (mode: string | undefined) => {
  if (mode === undefined) return [];

  return [
    {
      config: {
        name: 'measurement-ssr-fixture',
        compatibilityDate: '2026-09-25',
        compatibilityFlags: ['nodejs_compat'],
        env: { MODE: { type: 'text' as const, value: mode } },
        exports: { Evidence: { type: 'durable-object' as const, storage: 'sqlite' as const } },
        manifest: {
          mainModule: 'fixture.js',
          modules: { 'fixture.js': { type: 'esm' as const, contents: measurementSsrFixture } },
        },
      },
    },
  ];
};
