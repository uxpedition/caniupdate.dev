import { Option, Result, Schema, String as Str } from 'effect';

// The subscription URL a submission answers with is built by the private briefing service from its own configuration,
// so a local session advertises a loopback URL whatever host the browser loaded the page from. A browser on another
// device — the README's Tailscale workflow — would dial its own loopback and never reach the service, so a loopback
// advertisement is re-pointed at the host the request arrived on, keeping the advertised scheme, port, and path. A
// deployed service advertises its real hostname, which is the only host that serves it, and is returned untouched.

const isLoopbackHostname = Schema.is(
  Schema.Union([Schema.Literals(['localhost', '[::1]']), Schema.String.check(Schema.isPattern(/^127\./))]),
);

const keepNonEmpty = Option.filter(Schema.is(Schema.NonEmptyString));

const hasScheme = Str.includes('://');

const keepAbsoluteOrigin = Option.filter(hasScheme);

// URL parsing is the platform leaf: retain its IPv6/port handling and ignore invalid header candidates.
const parseHostname = (candidate: string): Option.Option<string> =>
  Result.try(() => new URL(hasScheme(candidate) ? candidate : `http://${candidate}`).hostname).pipe(
    Result.getSuccess,
    keepNonEmpty,
  );

const readHostname = Option.flatMap(parseHostname);

/** Prefer the first valid Origin host; opaque Origin values carry no host and fall back to Host. */
const requestedHostname = (origin: string | undefined, host: string | undefined): Option.Option<string> =>
  Option.orElse(Option.fromUndefinedOr(origin).pipe(keepAbsoluteOrigin, keepNonEmpty, readHostname), () =>
    Option.fromUndefinedOr(host).pipe(keepNonEmpty, readHostname),
  );

/**
 * The subscription URL this request must answer with. Both headers are client-supplied, and both can only move the
 * host of the socket URL this response already carries, so a spoofed value misdirects only the client that sent it.
 */
export const browserBriefingSocketUrl = (
  eventsUrl: string,
  origin: string | undefined,
  host: string | undefined,
): string => {
  const socket = new URL(eventsUrl);
  const advertised = socket.hostname;

  // A loopback hostname names the machine serving the page, never a site the requesting browser can dial back.
  if (!isLoopbackHostname(advertised)) return eventsUrl;

  const replacement = Option.filter(requestedHostname(origin, host), (hostname) => hostname !== advertised);

  return Option.getOrElse(
    Option.map(replacement, (hostname) => {
      // Native host assignment deliberately keeps the advertised scheme, port, path, query and fragment.
      socket.hostname = hostname;

      return socket.toString();
    }),
    () => eventsUrl,
  );
};
