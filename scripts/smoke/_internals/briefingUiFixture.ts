import assert from 'node:assert/strict';

import { Deferred, Effect, Number as Num, Schema, String } from 'effect';
import type { BrowserType, Page, WebSocketRoute } from 'playwright';

import {
  decodeBriefingJobEvent,
  decodeBriefingSubmission,
  type BriefingJobEvent,
} from '../../../shared/comparison/briefing/briefingJob.defs.ts';
import { comparisonStatusRuntime } from './comparisonStatus.ts';

const HASH = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const identity = { packageName: 'review-fixture', from: '1.0.0', to: '2.0.0' };

const NOTE_TEXT = 'Inspect the declared type entry points.';

const completedBriefing: Extract<BriefingJobEvent, { status: 'available' }>['briefing'] = {
  status: 'available',
  model: 'read-only-browser-fixture',
  bullets: [{ kind: 'change', basis: 'fact', text: NOTE_TEXT, evidenceNumbers: [0] }],
  sources: [
    {
      number: 0,
      id: 'comparison.types',
      kind: 'fact',
      label: 'Declared types',
      urls: [],
      text: 'Published type declarations.',
    },
  ],
};

const running = decodeBriefingJobEvent({ status: 'running', revision: 1 });

const staleCompletion = decodeBriefingJobEvent({
  status: 'available',
  revision: 0,
  briefing: {
    ...completedBriefing,
    bullets: [{ kind: 'coverage', basis: 'inference', text: 'Stale notes must not win.', evidenceNumbers: [] }],
  },
});

const completed = decodeBriefingJobEvent({ status: 'available', revision: 2, briefing: completedBriefing });

const decodeCounts = Schema.decodeUnknownSync(Schema.Struct({ submissions: Schema.Natural }));

/** Browser-only transport: no request reaches a submission owner, provider, queue or socket server. */
const installPendingBriefing = async (page: Page, origin: string) => {
  const ready = Deferred.makeUnsafe<WebSocketRoute>();
  const events = new URL(`/read-only-briefing-fixture/${HASH}`, origin);
  events.protocol = 'ws:';

  const submission = decodeBriefingSubmission({
    ...identity,
    status: 'queued',
    hash: HASH,
    eventsUrl: events.href,
    revision: 0,
  });

  let requests = 0;

  await page.routeWebSocket(events.href, (socket) => {
    Effect.runSync(Deferred.succeed(ready, socket));
  });
  await page.route(
    (url) => String.Equivalence(url.pathname, '/api/package/review-fixture/compare/briefing'),
    async (route) => {
      if (!String.Equivalence(route.request().method(), 'POST')) return route.fallback();
      const url = new URL(route.request().url());
      assert.equal(url.searchParams.get('from'), identity.from);
      assert.equal(url.searchParams.get('to'), identity.to);
      requests = Num.increment(requests);
      await route.fulfill({ status: 202, json: submission });
    },
  );

  return {
    requests: () => requests,
    socket: () => Effect.runPromise(Deferred.await(ready).pipe(Effect.timeout('10 seconds'))),
  };
};

const verifyPendingSummary = async (page: Page, socket: WebSocketRoute) => {
  const notes = page.locator('details').filter({ has: page.getByLabel('AI briefing') });
  const summary = notes.locator('summary');
  await summary.getByText(/queued/i).waitFor();
  assert.equal(await summary.getAttribute('aria-disabled'), 'true');
  await summary.focus();
  await page.keyboard.press('Enter');
  assert.equal(await notes.getAttribute('open'), null, 'pending notes cannot expand while facts remain readable');
  socket.send(JSON.stringify(running));
  await summary.getByText(/generating/i).waitFor();
};

const exercisePendingBriefing = async (page: Page, origin: string) => {
  const fixture = await installPendingBriefing(page, origin);
  assert.equal((await page.goto(`${origin}/review-fixture/1.0.0...2.0.0`))?.status(), 200);
  const socket = await fixture.socket();
  assert.equal(await page.locator('#comparison-node').isVisible(), true, 'facts remain visible while a job is queued');
  await verifyPendingSummary(page, socket);
  socket.send(JSON.stringify(staleCompletion));
  socket.send(JSON.stringify(completed));
  const notes = page.locator('details').filter({ has: page.getByLabel('AI briefing') });
  await notes.locator('summary').click();
  const briefing = page.getByLabel('AI briefing');
  await briefing.getByText(NOTE_TEXT).waitFor();
  await briefing.locator('a[href="#comparison-types"]').click();
  assert.equal(
    await page.locator('#comparison-types').isVisible(),
    true,
    'completed socket notes reveal their real nested evidence',
  );
  assert.equal(fixture.requests(), 1, 'queued/running observation does not resubmit generation');
};

export const verifyPendingBriefingUi = async (engine: BrowserType) => {
  const runtime = await comparisonStatusRuntime(0, { scenario: 'loading' });
  const browser = await engine.launch({ headless: true });

  try {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await exercisePendingBriefing(page, (await runtime.ready).origin);
    const worker = await runtime.getWorker('measurement-ssr-fixture');
    const counts = decodeCounts(await (await worker.fetch('https://fixture/counts')).json());
    assert.equal(counts.submissions, 0, 'browser fixtures never call the actual submission owner');
    assert.deepEqual(errors, [], `${engine.name()}: queued/running/available hydration and citation reveal`);
  } finally {
    await browser.close();
    await runtime.dispose();
  }
};
