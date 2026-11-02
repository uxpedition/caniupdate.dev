import { Schema } from 'effect';
import { describe, expect, it } from 'vitest';

import type { BriefingEvidence } from '#shared/comparison/briefing/briefing.defs';
import type {
  PackageEvidenceNamespace,
  PackageEvidenceResponse,
} from '#shared/comparison/evidence/packageEvidence.defs';

import {
  decodePackageEvidenceRequest,
  getBriefingEvidence,
  getPackageMeasurements,
  getPackageMetadata,
  PackageEvidenceClientError,
} from './evidenceClient';

const request = { packageName: 'minimist', from: '1.0.0', to: '2.0.0' };

const evidence: BriefingEvidence = {
  packageName: 'minimist',
  from: '1.0.0',
  to: '2.0.0',
  sources: [
    {
      number: 1,
      id: 'comparison.node',
      kind: 'fact',
      label: 'Computed Node engine declaration comparison',
      urls: ['https://registry.npmjs.org/minimist/1.0.0', 'https://registry.npmjs.org/minimist/2.0.0'],
      text: JSON.stringify({ changed: true, from: '>=18', to: '>=20' }),
    },
  ],
  gaps: [],
};

const response = (value: Schema.Json | BriefingEvidence, status = 200): PackageEvidenceResponse =>
  Response.json(value, { status });

const binding = (fetch: () => Promise<PackageEvidenceResponse>): PackageEvidenceNamespace => ({
  idFromName: () => ({}),
  get: () => ({ fetch: async () => await fetch() }),
});

describe('package evidence client failures', () => {
  it('rejects invalid comparison input before selecting a missing binding', async () => {
    const invalid = { ...request, from: '' };

    expect(() => decodePackageEvidenceRequest(invalid)).toThrow(PackageEvidenceClientError);

    for (const getter of [getBriefingEvidence, getPackageMeasurements]) {
      const result = getter(undefined, invalid);

      expect(result).toBeInstanceOf(Promise);
      await expect(result).rejects.toMatchObject({ reason: 'protocol' });
    }
  });

  it('rejects invalid metadata input with its raw schema error before selecting a missing binding', async () => {
    const result = getPackageMetadata(undefined, 'invalid/package/name');

    expect(result).toBeInstanceOf(Promise);
    await expect(result).rejects.toBeInstanceOf(Schema.SchemaError);
  });

  it('distinguishes a missing binding from a malformed remote response', async () => {
    await expect(getBriefingEvidence(undefined, request)).rejects.toMatchObject({ reason: 'binding-unavailable' });
    await expect(
      getBriefingEvidence(
        binding(async () => response({})),
        request,
      ),
    ).rejects.toMatchObject({
      reason: 'protocol',
    });
  });

  it('distinguishes a binding transport failure from an upstream rejection', async () => {
    await expect(
      getBriefingEvidence(
        binding(async () => {
          throw new Error('private binding failed');
        }),
        request,
      ),
    ).rejects.toMatchObject({ reason: 'transport' });

    await expect(
      getBriefingEvidence(
        binding(async () => response({ error: 'private details' }, 429)),
        request,
      ),
    ).rejects.toMatchObject({ reason: 'upstream', statusCode: 429 });
  });

  it('classifies response-stream failures as transport for bounded and unbounded payloads', async () => {
    const responseWithBrokenBody: PackageEvidenceResponse = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: {
        cancel: async () => {},
        getReader: () => ({
          read: async () => {
            throw new Error('response stream failed');
          },
          cancel: async () => {},
          releaseLock: () => {},
        }),
      },
    };

    const bindingWithBrokenBody = binding(async () => responseWithBrokenBody);

    await expect(getBriefingEvidence(bindingWithBrokenBody, request)).rejects.toMatchObject({ reason: 'transport' });
    await expect(getPackageMeasurements(bindingWithBrokenBody, request)).rejects.toMatchObject({ reason: 'transport' });
  });

  it('classifies malformed JSON as a protocol failure', async () => {
    await expect(
      getBriefingEvidence(
        binding(async () => new Response('{')),
        request,
      ),
    ).rejects.toMatchObject({
      reason: 'protocol',
    });
    await expect(
      getPackageMeasurements(
        binding(async () => new Response('{')),
        request,
      ),
    ).rejects.toMatchObject({
      reason: 'protocol',
    });
  });

  it.each([
    { name: 'measurements', read: (namespace: PackageEvidenceNamespace) => getPackageMeasurements(namespace, request) },
    { name: 'briefing', read: (namespace: PackageEvidenceNamespace) => getBriefingEvidence(namespace, request) },
    {
      name: 'metadata',
      read: (namespace: PackageEvidenceNamespace) => getPackageMetadata(namespace, request.packageName),
    },
  ])('creates independent protocol errors for separate $name decodes', async ({ read }) => {
    const namespace = binding(async () => new Response('{'));
    const first = await read(namespace).catch((cause: unknown) => cause);
    const second = await read(namespace).catch((cause: unknown) => cause);

    expect(first).toBeInstanceOf(PackageEvidenceClientError);
    expect(second).toMatchObject({ reason: 'protocol' });
    expect(first).not.toBe(second);
  });

  it('preserves a lock-release failure over a read failure and failed best-effort cancellation', async () => {
    const releaseFailure = new PackageEvidenceClientError('upstream', 418);

    const brokenResponse: PackageEvidenceResponse = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: {
        cancel: async () => {},
        getReader: () => ({
          read: async () => {
            throw new Error('read failed');
          },
          cancel: async () => {
            throw new Error('cancel failed');
          },
          releaseLock: () => {
            throw releaseFailure;
          },
        }),
      },
    };

    await expect(
      getPackageMeasurements(
        binding(async () => brokenResponse),
        request,
      ),
    ).rejects.toBe(releaseFailure);
  });

  it('rejects a structurally incomplete measurements envelope as a protocol failure', async () => {
    await expect(
      getPackageMeasurements(
        binding(async () =>
          response({
            packageName: 'minimist',
            comparison: {},
            from: { version: '1.0.0', tarball: {} },
            to: { version: '2.0.0', tarball: {} },
          }),
        ),
        request,
      ),
    ).rejects.toMatchObject({ reason: 'protocol' });
  });

  it('returns validated evidence unchanged on a successful response', async () => {
    await expect(
      getBriefingEvidence(
        binding(async () => response(evidence)),
        request,
      ),
    ).resolves.toEqual(evidence);
  });
});
