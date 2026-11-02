import { Array as Arr, Match, Option, Result, String as Str } from 'effect';

import type {
  AvailablePackageBriefing,
  BriefingSource,
  BriefingUnavailableReason,
  PackageBriefing,
} from '#shared/comparison/briefing/briefing.defs';
import type { BriefingStatus } from '~/composables/briefingSubscription';
import { citationAnchorId } from '~/pages/[packageName]/comparisonCitations';

const pendingMessages: Record<BriefingStatus, string> = {
  queued: 'Queued for generation. Package facts are available independently.',
  running: 'Generating the briefing. Package facts are available independently.',
};

export const pendingBriefingMessage = Match.type<BriefingStatus | undefined>().pipe(
  Match.when(undefined, () => 'Generating the briefing. Package facts are available independently.'),
  Match.orElse((status) => pendingMessages[status]),
);

export const unavailableBriefingMessages: Record<BriefingUnavailableReason, string> = {
  'not-configured': 'AI briefing is not configured for this environment.',
  'invalid-config': 'AI briefing configuration is invalid.',
  'provider-error': 'The AI provider could not generate a briefing.',
  'cache-error': 'The saved AI briefing could not be read or written.',
  timeout: 'The AI briefing took too long to complete.',
  'invalid-response': 'The AI provider returned an unusable response.',
};

const citationResult = {
  onNone: () => Result.failVoid,
  onSome: (source: BriefingSource) =>
    Result.succeed({
      number: source.number,
      anchorId: citationAnchorId(source.id),
      label: source.label,
    }),
};

const citedBullets = (briefing: AvailablePackageBriefing) => {
  // Search the briefing's own packet in order; duplicate numbers select the first source, including zero.
  const citationFor = (number: number) =>
    Option.match(
      Arr.findFirst(briefing.sources, (source) => source.number === number),
      citationResult,
    );

  return Arr.map(briefing.bullets, (bullet) => ({
    bullet,
    citations: Arr.filterMap(bullet.evidenceNumbers, citationFor),
  }));
};

export const briefingBullets = Match.type<PackageBriefing | undefined>().pipe(
  Match.when({ status: 'available' }, citedBullets),
  Match.orElse(() => []),
);

const isComparisonSource = Str.startsWith('comparison.');

const evidenceRow = (source: BriefingSource) => ({
  source,
  anchorId: isComparisonSource(source.id) ? undefined : citationAnchorId(source.id),
});

export const evidenceRows = Arr.map(evidenceRow);
