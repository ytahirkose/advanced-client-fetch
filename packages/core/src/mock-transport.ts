/**
 * In-memory transport for tests and demos: no network, no msw, no dependency.
 */

import type { Transport } from './types';

/** A canned reply: a `Response`, a JSON-able value, or a function that builds either. */
export type MockReply =
  | Response
  | { status?: number; headers?: Record<string, string>; body?: unknown; delayMs?: number }
  | ((request: Request) => Response | Promise<Response>);

/** One route of {@link createMockTransport}. */
export interface MockRoute {
  /** HTTP method (default: any) */
  method?: string;
  /** Exact URL, URL path (`/users/1`), RegExp, or predicate */
  url: string | RegExp | ((url: URL, request: Request) => boolean);
  /** Reply (a `Response` is cloned for every call) */
  reply: MockReply;
  /** Use this route only for the first `times` matching calls */
  times?: number;
}

/** A transport that also records the requests it received. */
export interface MockTransport extends Transport {
  /** Requests received so far (clones, bodies still readable) */
  readonly calls: Request[];
  /** Add a route (routes are matched in insertion order) */
  on(route: MockRoute): MockTransport;
  /** Forget recorded calls */
  reset(): void;
}

/**
 * Create a transport that answers from routes instead of the network. Unmatched requests get a
 * 404 (or `fallback`). Respects the request's `AbortSignal`, so timeouts and cancellation behave as
 * with real `fetch`.
 *
 * @example
 * const transport = createMockTransport([
 *   { method: 'GET', url: '/users/1', reply: { body: { id: 1 } } },
 *   { url: /\/flaky$/, reply: { status: 503 }, times: 2 },
 *   { url: /\/flaky$/, reply: { body: 'ok' } },
 * ]);
 * const client = createClient({ baseURL: 'https://api.test', transport });
 */
export function createMockTransport(
  routes: MockRoute[] = [],
  options: { fallback?: MockReply } = {}
): MockTransport {
  const table = routes.map((route) => ({ ...route, used: 0 }));
  const calls: Request[] = [];

  const matches = (route: MockRoute, request: Request): boolean => {
    if (route.method && route.method.toUpperCase() !== request.method.toUpperCase()) return false;
    const url = new URL(request.url);
    if (typeof route.url === 'string') {
      return route.url === request.url || route.url === url.pathname || route.url === url.pathname + url.search;
    }
    if (route.url instanceof RegExp) return route.url.test(request.url);
    return route.url(url, request);
  };

  const build = async (reply: MockReply, request: Request): Promise<Response> => {
    if (typeof reply === 'function') return reply(request);
    if (reply instanceof Response) return reply.clone();
    if (reply.delayMs) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, reply.delayMs);
        request.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(request.signal.reason);
          },
          { once: true }
        );
      });
    }
    const headers = new Headers(reply.headers);
    let body: BodyInit | null = null;
    if (reply.body !== undefined && reply.body !== null) {
      if (typeof reply.body === 'string' || reply.body instanceof Uint8Array || reply.body instanceof ReadableStream) {
        body = reply.body as BodyInit;
      } else {
        body = JSON.stringify(reply.body);
        if (!headers.has('content-type')) headers.set('content-type', 'application/json');
      }
    }
    return new Response(body, { status: reply.status ?? 200, headers });
  };

  const transport = (async (request: Request) => {
    request.signal?.throwIfAborted?.();
    calls.push(request.clone());
    for (const route of table) {
      if (route.times !== undefined && route.used >= route.times) continue;
      if (!matches(route, request)) continue;
      route.used++;
      return build(route.reply, request);
    }
    return options.fallback
      ? build(options.fallback, request)
      : new Response(`No mock route for ${request.method} ${request.url}`, { status: 404 });
  }) as MockTransport;

  Object.defineProperty(transport, 'calls', { value: calls });
  transport.on = (route: MockRoute) => {
    table.push({ ...route, used: 0 });
    return transport;
  };
  transport.reset = () => {
    calls.length = 0;
  };
  return transport;
}
