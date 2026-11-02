import type { Schema } from 'effect';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { briefingEvidenceHash } from '../../../server/comparison/briefing/generation';
import { startProviderFixture, type ProviderFixture } from '../test/provider.stub';
import { openStateDir, packetFor, removeStateDirs, startRuntime, type RuntimeFixture } from '../test/worker.harness';

let provider: ProviderFixture;

let runtime: RuntimeFixture;

beforeAll(async () => {
  provider = await startProviderFixture();
  runtime = await startRuntime({ stateDir: await openStateDir(), consumer: false, jobRecordControl: true });
}, 180_000);

afterAll(async () => {
  await runtime.dispose();
  await provider.close();
  await removeStateDirs();
});

const malformedFields: readonly { label: string; fields: Record<string, Schema.Json | undefined> }[] = [
  { label: 'missing generation', fields: { generationId: undefined } },
  { label: 'null generation', fields: { generationId: null } },
  { label: 'string generation', fields: { generationId: '7' } },
  { label: 'negative generation', fields: { generationId: -1 } },
  { label: 'fractional revision', fields: { revision: 1.5 } },
  { label: 'negative attempts', fields: { dispatchAttempts: -1 } },
  { label: 'unknown state', fields: { state: 'missing' } },
  { label: 'invalid hash', fields: { hash: 'not-a-hash' } },
  { label: 'invalid lease', fields: { leaseUntil: 'soon' } },
  { label: 'invalid fence', fields: { fence: null } },
  { label: 'invalid reason', fields: { reason: 'PRIVATE_RECORD_MARKER' } },
  { label: 'invalid packet', fields: { packet: { packageName: 'PRIVATE_RECORD_MARKER' } } },
];

describe('persisted briefing job records', () => {
  it.each(malformedFields)(
    'refuses $label without replacing the generation or running the provider',
    async ({ label, fields }) => {
      const packet = packetFor(`record-${label.replaceAll(' ', '-')}`, '1.0.0', '2.0.0');
      const hash = briefingEvidenceHash(packet);
      const record = { hash, generationId: 7, revision: 12, state: 'unavailable', dispatchAttempts: 2, ...fields };
      await runtime.seedJobRecord(hash, record);
      const stored = await runtime.storedJobRecord(hash);

      expect(await runtime.submit(packet)).toMatchObject({
        httpStatus: 503,
        error: 'cache-error',
        submission: undefined,
      });
      expect(await runtime.runJob(hash, 7)).toEqual({ status: 503, body: { error: 'cache-error' } });
      expect(await runtime.storedJobRecord(hash)).toEqual(stored);
      expect(provider.requestsFor(packet.packageName)).toBe(0);
    },
    60_000,
  );

  it('treats persisted null as corruption, not an absent job', async () => {
    const packet = packetFor('record-null', '1.0.0', '2.0.0');
    const hash = briefingEvidenceHash(packet);
    await runtime.seedJobRecord(hash, null);

    expect(await runtime.submit(packet)).toMatchObject({
      httpStatus: 503,
      error: 'cache-error',
      submission: undefined,
    });
    expect(await runtime.storedJobRecord(hash)).toBeNull();
    expect(provider.requestsFor(packet.packageName)).toBe(0);
  }, 60_000);

  it('joins the same generation when optional stored trace data is malformed', async () => {
    const packet = packetFor('record-invalid-diagnostic', '1.0.0', '2.0.0');
    const hash = briefingEvidenceHash(packet);
    await runtime.seedJobRecord(hash, {
      hash,
      generationId: 7,
      revision: 12,
      state: 'queued',
      dispatchAttempts: 2,
      packet,
      traceContext: { traceId: 'PRIVATE_RECORD_MARKER', spanId: '0' },
    });

    expect(await runtime.submit(packet)).toMatchObject({
      httpStatus: 200,
      error: undefined,
      submission: { status: 'queued', revision: 12 },
    });
    expect(await runtime.storedJobRecord(hash)).toMatchObject({
      hash,
      generationId: 7,
      revision: 12,
      state: 'queued',
      dispatchAttempts: 2,
      packet,
    });
    expect(provider.requestsFor(packet.packageName)).toBe(0);
  }, 60_000);

  it('joins a restarted historical queued record without creating a new generation', async () => {
    const stateDir = await openStateDir();
    const packet = packetFor('record-historical-queued', '1.0.0', '2.0.0');
    const hash = briefingEvidenceHash(packet);
    const parked = await startRuntime({ stateDir, consumer: false, jobRecordControl: true });

    try {
      // Older pending records may lack context, packet, lease, fence and reason.
      await parked.seedJobRecord(hash, { hash, generationId: 7, revision: 12, state: 'queued', dispatchAttempts: 2 });
    } finally {
      await parked.dispose();
    }

    const resumed = await startRuntime({ stateDir, consumer: false, jobRecordControl: true, installSchema: false });

    try {
      expect(await resumed.submit(packet)).toMatchObject({ submission: { status: 'queued', revision: 12 } });
      expect(await resumed.storedJobRecord(hash)).toMatchObject({ generationId: 7, revision: 12, dispatchAttempts: 2 });
      expect(provider.requestsFor(packet.packageName)).toBe(0);
    } finally {
      await resumed.dispose();
    }
  }, 60_000);

  it('keeps a zero fence and discards private pending fields when missing-packet recovery settles', async () => {
    const packet = packetFor('record-zero-fence', '1.0.0', '2.0.0');
    const hash = briefingEvidenceHash(packet);
    await runtime.seedJobRecord(hash, {
      hash,
      generationId: 7,
      revision: 12,
      state: 'queued',
      dispatchAttempts: 2,
      fence: 0,
      leaseUntil: 0,
      traceContext: { traceId: '1'.repeat(32), spanId: '2'.repeat(16) },
      reason: 'timeout',
    });

    expect(await runtime.runJob(hash, 7)).toEqual({
      status: 200,
      body: { status: 'unavailable', revision: 13, reason: 'cache-error' },
    });
    expect(await runtime.storedJobRecord(hash)).toEqual({
      hash,
      generationId: 7,
      revision: 13,
      state: 'unavailable',
      dispatchAttempts: 2,
      fence: 0,
      reason: 'cache-error',
    });
    expect(provider.requestsFor(packet.packageName)).toBe(0);

    // Only an explicit submission restarts the terminal generation; an old Queue pointer must remain stale.
    expect(await runtime.submit(packet)).toMatchObject({ submission: { status: 'queued', revision: 14 } });
    expect(await runtime.runJob(hash, 7)).toEqual({ status: 200, body: { status: 'queued', revision: 14 } });
    expect(await runtime.storedJobRecord(hash)).toMatchObject({ generationId: 8, revision: 14, dispatchAttempts: 1 });
    expect(provider.requestsFor(packet.packageName)).toBe(0);
  }, 60_000);
});
