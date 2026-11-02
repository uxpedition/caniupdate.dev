import type { ReadableEventMap } from 'node:stream';

import { Boolean, flow, MutableRef, Predicate, Schema, String } from 'effect';

import { TelemetryIngressError } from '../api/telemetry/_internals/ingress';

/**
 * Declared shapes H3 1 (Node development) and workerd (web) expose. Leaves are platform-owned: each is
 * narrowed by a guard at its use site before it is read as a concrete type.
 */
type RequestContainer = { readonly request?: unknown };

type EventContainer = {
  readonly node?: { readonly req?: unknown; readonly res?: unknown } | undefined;
  readonly web?: RequestContainer | undefined;
  readonly context?: { readonly cloudflare?: unknown; readonly clientAddress?: unknown } | undefined;
  readonly req?: unknown;
  readonly method?: unknown;
  readonly path?: unknown;
  readonly headers?: unknown;
};

const isScalarString = Schema.is(Schema.String);

const isRequestContainer = Schema.is(Schema.Struct({ request: Schema.Unknown }));

const isRemoteAddressSocket = Schema.is(Schema.Struct({ remoteAddress: Schema.String }));

const isEncryptedHttpSocket = Schema.is(Schema.Struct({ encrypted: Schema.Literal(true) }));

const normalizeRequestPath = String.replace(/^[/\\]+/, '/');

const normalizeForwardedProtocol = flow(String.trim, String.toLowerCase);

const isBodylessMethod = Schema.is(Schema.Literals(['GET', 'HEAD']));

const requestProtocol = Boolean.match({
  onTrue: () => 'https',
  onFalse: () => 'http',
});

const isNodeRequestChunk = Predicate.or(
  isScalarString,
  (value: unknown): value is Uint8Array => value instanceof Uint8Array,
);

interface LegacyNodeRequest {
  readonly method?: string;
  readonly url?: string;
  readonly originalUrl?: string;
  readonly socket?: unknown;
  on(event: 'data', listener: (...args: ReadableEventMap['data']) => void): void;
  on(event: 'end', listener: () => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  pause(): void;
  resume(): void;
  destroy(): void;
}

interface LegacyNodeResponse {
  readonly writableFinished: boolean;
  once(event: 'finish' | 'close', listener: () => void): void;
}

const isLegacyNodeRequestFields = Schema.is(
  Schema.Struct({
    on: Schema.Unknown,
    pause: Schema.Unknown,
    resume: Schema.Unknown,
    destroy: Schema.Unknown,
  }),
);

const isLegacyNodeResponseFields = Schema.is(
  Schema.Struct({
    writableFinished: Schema.Boolean,
    once: Schema.Unknown,
  }),
);

const isLegacyNodeRequest = (value: unknown): value is LegacyNodeRequest =>
  isLegacyNodeRequestFields(value) &&
  Predicate.isFunction(value.on) &&
  Predicate.isFunction(value.pause) &&
  Predicate.isFunction(value.resume) &&
  Predicate.isFunction(value.destroy);

const isLegacyNodeResponse = (value: unknown): value is LegacyNodeResponse =>
  isLegacyNodeResponseFields(value) && Predicate.isFunction(value.once);

const nodeResponseFromEvent = (event: EventContainer): LegacyNodeResponse | undefined => {
  const node = event.node;

  if (Predicate.isUndefined(node)) return undefined;

  return isLegacyNodeResponse(node.res) ? node.res : undefined;
};

const headersFromEvent = (event: EventContainer): Headers => {
  const headers = event.headers;

  if (!(headers instanceof Headers)) throw new TelemetryIngressError(400);

  return headers;
};

const textEncoder = new TextEncoder();

type NodeRequestBodyState = MutableRef.MutableRef<boolean>;

// Node emitters and Web Streams require synchronous receiver calls; an Effect ref owns liveness.
const enqueueNodeRequestChunk = (
  request: LegacyNodeRequest,
  controller: ReadableStreamDefaultController<Uint8Array>,
  state: NodeRequestBodyState,
  chunk: string | Uint8Array,
): void => {
  if (Boolean.not(MutableRef.get(state))) return;
  request.pause();
  controller.enqueue(isScalarString(chunk) ? textEncoder.encode(chunk) : chunk);
};

const closeNodeRequestBody = (
  controller: ReadableStreamDefaultController<Uint8Array>,
  state: NodeRequestBodyState,
): void => {
  if (Boolean.not(MutableRef.get(state))) return;
  MutableRef.set(state, false);
  controller.close();
};

const failNodeRequestBody = (
  controller: ReadableStreamDefaultController<Uint8Array>,
  state: NodeRequestBodyState,
  error: Error,
): void => {
  if (Boolean.not(MutableRef.get(state))) return;
  MutableRef.set(state, false);
  controller.error(Predicate.isError(error) ? error : new Error('Request body stream failed'));
};

const startNodeRequestBody = (
  request: LegacyNodeRequest,
  controller: ReadableStreamDefaultController<Uint8Array>,
  state: NodeRequestBodyState,
): void => {
  request.pause();
  request.on('data', (chunk) => {
    if (Boolean.not(MutableRef.get(state))) return;
    const value: unknown = chunk;

    if (isNodeRequestChunk(value)) {
      enqueueNodeRequestChunk(request, controller, state, value);
    } else {
      request.pause();
      MutableRef.set(state, false);
      controller.error(new TypeError('Invalid request body chunk'));
      request.destroy();
    }
  });
  request.on('end', () => closeNodeRequestBody(controller, state));
  request.on('error', (error) => failNodeRequestBody(controller, state, error));
};

const cancelNodeRequestBody = (
  request: LegacyNodeRequest,
  response: LegacyNodeResponse | undefined,
  state: NodeRequestBodyState,
): void => {
  MutableRef.set(state, false);
  request.pause();

  if (response === undefined || response.writableFinished) {
    request.destroy();

    return;
  }

  // Destroying the incoming request first aborts Nitro's error response (and can stall its dev proxy).
  const destroy = () => {
    request.destroy();
  };

  response.once('finish', destroy);
  response.once('close', destroy);
};

const nodeRequestBody = (request: LegacyNodeRequest, response?: LegacyNodeResponse): ReadableStream<Uint8Array> => {
  const state: NodeRequestBodyState = MutableRef.make(true);

  return new ReadableStream<Uint8Array>({
    start(controller) {
      startNodeRequestBody(request, controller, state);
    },
    pull() {
      if (MutableRef.get(state)) request.resume();
    },
    cancel() {
      cancelNodeRequestBody(request, response, state);
    },
  });
};

const requestFromContainer = (container: RequestContainer): Request | undefined => {
  if (!isRequestContainer(container)) return undefined;

  return container.request instanceof Request ? container.request : undefined;
};

const webRequestFromEvent = (event: EventContainer): Request | undefined => {
  const web = event.web;

  if (Predicate.isUndefined(web)) return undefined;

  return requestFromContainer(web);
};

const cloudflareRequestFromEvent = (event: EventContainer): Request | undefined => {
  if (Predicate.isUndefined(event.context)) return undefined;

  const cloudflare = event.context.cloudflare;

  return isRequestContainer(cloudflare) ? requestFromContainer(cloudflare) : undefined;
};

const requestFromEvent = (event: EventContainer): Request | undefined => {
  const web = webRequestFromEvent(event);

  if (Predicate.isNotUndefined(web)) return web;
  const cloudflare = cloudflareRequestFromEvent(event);

  if (Predicate.isNotUndefined(cloudflare)) return cloudflare;

  return event.req instanceof Request ? event.req : undefined;
};

const nodeRequestFromEvent = (event: EventContainer): LegacyNodeRequest | undefined => {
  if (isLegacyNodeRequest(event.req)) return event.req;

  const node = event.node;

  if (Predicate.isUndefined(node)) return undefined;

  return isLegacyNodeRequest(node.req) ? node.req : undefined;
};

const nodeRequestURL = (headers: Headers, request: LegacyNodeRequest, path: string): URL => {
  const requestedHost = headers.get('host');
  const host = Predicate.isNullish(requestedHost) ? 'localhost' : requestedHost;
  const forwarded = headers.get('x-forwarded-proto');
  const forwardedProtocol = Predicate.isNullish(forwarded) ? undefined : normalizeForwardedProtocol(forwarded);
  const socket = request.socket;
  const encrypted = Predicate.isNotUndefined(socket) && isEncryptedHttpSocket(socket);
  const protocol = requestProtocol(Boolean.or(forwardedProtocol === 'https', encrypted));

  try {
    return new URL(normalizeRequestPath(path), `${protocol}://${host}`);
  } catch {
    throw new TelemetryIngressError(400);
  }
};

const requestMethodFromEvent = (event: EventContainer, request: LegacyNodeRequest): string | undefined => {
  const method = isScalarString(event.method) ? event.method : undefined;

  return Predicate.isNullish(method) ? request.method : method;
};

const requestPathFromEvent = (event: EventContainer, request: LegacyNodeRequest): string | undefined => {
  // Refine live properties without capturing them: successful checks deliberately read again.
  if (Predicate.isNotUndefined(request.originalUrl)) return request.originalUrl;

  if (Predicate.isNotUndefined(request.url)) return request.url;

  return isScalarString(event.path) ? event.path : undefined;
};

const createLegacyWebRequest = (
  event: EventContainer,
  request: LegacyNodeRequest,
  method: string,
  path: string,
): Request => {
  const headers = headersFromEvent(event);
  const url = nodeRequestURL(headers, request, path);

  const body = isBodylessMethod(method) ? undefined : nodeRequestBody(request, nodeResponseFromEvent(event));

  try {
    // Request/Headers/URL retain native ABI errors; bodyless methods omit both keys entirely.
    const init: RequestInit & { readonly duplex?: 'half' } = Predicate.isUndefined(body)
      ? { method, headers }
      : { method, headers, body, duplex: 'half' };

    return new Request(url, init);
  } catch {
    void body?.cancel().catch(() => undefined);
    throw new TelemetryIngressError(400);
  }
};

/** Preserve the H3 1 Node request body as a backpressured Web stream for bounded ingress. */
export const toTelemetryRequest = (event: EventContainer): Request => {
  if (!Predicate.isObjectOrArray(event)) throw new TelemetryIngressError(400);
  const nodeRequest = nodeRequestFromEvent(event);

  if (Predicate.isNotUndefined(nodeRequest)) {
    const method = requestMethodFromEvent(event, nodeRequest);
    const path = requestPathFromEvent(event, nodeRequest);

    if (Predicate.isUndefined(method) || Predicate.isUndefined(path)) {
      throw new TelemetryIngressError(400);
    }

    return createLegacyWebRequest(event, nodeRequest, method, path);
  }

  const request = requestFromEvent(event);

  if (Predicate.isUndefined(request)) throw new TelemetryIngressError(400);

  return request;
};

const contextClientAddress = (event: EventContainer): string | undefined => {
  if (Predicate.isUndefined(event.context)) return undefined;

  return isScalarString(event.context?.clientAddress) ? event.context?.clientAddress : undefined;
};

const nodeClientAddress = (event: EventContainer): string | undefined => {
  const socket = nodeRequestFromEvent(event)?.socket;

  const address = Predicate.isUndefined(socket) || !isRemoteAddressSocket(socket) ? undefined : socket.remoteAddress;

  return address;
};

const eventClientAddress = (event: EventContainer): string | undefined => {
  const address = contextClientAddress(event);

  return Predicate.isNullish(address) ? nodeClientAddress(event) : address;
};

export const telemetryClientAddress = (event: EventContainer, request: Request): string | undefined => {
  if (Predicate.isObjectOrArray(event)) {
    const address = eventClientAddress(event);

    if (Predicate.isNotUndefined(address)) return address;
  }

  const headerAddress = request.headers.get('cf-connecting-ip');

  return Predicate.isNullish(headerAddress) ? undefined : headerAddress;
};
