import { describe, it, expect, vi, afterEach } from 'vitest';
import { createClient, generateRequestId } from '../index';

describe('second review pass (2026-12-22): runtime', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('B1: works without a global `crypto` (Node 18)', async () => {
    vi.stubGlobal('crypto', undefined);
    expect(generateRequestId()).toMatch(/^req_/);
    const client = createClient({
      transport: async () => new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } })
    });
    const res = await client.get('https://api.test/x');
    expect(res.data).toEqual({ ok: true });
  });
});

import { stripHtmlToText } from '../index';

describe('second review pass (2026-12-22): fetch tool', () => {
  it('B2: stripHtmlToText stays linear with many raw-text tags', () => {
    const html = '<script></script>'.repeat(Math.ceil((2 * 1024 * 1024) / 17));
    const started = performance.now();
    expect(stripHtmlToText(html)).toBe('');
    expect(performance.now() - started).toBeLessThan(1500);
    expect(stripHtmlToText('a<SCRIPT>x</ScRiPt >b<style>y</style/x>c')).toBe('a b c');
  });

  it('B23: unquoted apostrophes, closing tags with a slash, invalid code points', () => {
    expect(stripHtmlToText("<img alt=Don't src=x.png> Important <p>Second para</p>")).toBe(
      'Important\nSecond para'
    );
    expect(stripHtmlToText('<script>a</script/x>c')).toBe('c');
    expect(stripHtmlToText('a&#0;b&#55296;c')).toBe('a\ufffdb\ufffdc');
    expect(stripHtmlToText('<a href="x>y">link</a>')).toBe('link');
  });
});

import { createSafeClient, SecurityError as SecErr, DEFAULT_SENSITIVE_HEADERS } from '../index';

describe('second review pass (2026-12-22): redirects', () => {
  const redirectingTransport = (status: number, seen: Request[]) => async (req: Request) => {
    seen.push(req);
    if (req.url.startsWith('https://a.example/')) {
      return new Response(null, { status, headers: { location: 'https://b.example/next' } });
    }
    return new Response('ok');
  };

  it('B11: strips API-key style headers on cross-origin redirects (configurable)', async () => {
    expect(DEFAULT_SENSITIVE_HEADERS).toContain('x-api-key');
    const seen: Request[] = [];
    const client = createSafeClient({ transport: redirectingTransport(302, seen) });
    await client.get('https://a.example/start', {
      headers: { 'x-api-key': 'SECRET', 'x-goog-api-key': 'G', 'x-trace': 't' }
    });
    expect(seen[1].url).toBe('https://b.example/next');
    expect(seen[1].headers.get('x-api-key')).toBeNull();
    expect(seen[1].headers.get('x-goog-api-key')).toBeNull();
    expect(seen[1].headers.get('x-trace')).toBe('t');

    const custom: Request[] = [];
    const client2 = createSafeClient({ transport: redirectingTransport(302, custom), sensitiveHeaders: ['x-trace'] });
    await client2.get('https://a.example/start', { headers: { 'x-trace': 't' } });
    expect(custom[1].headers.get('x-trace')).toBeNull();
  });

  it('B24: a Location with credentials is a SecurityError, not a raw TypeError', async () => {
    const client = createSafeClient({
      transport: async () => new Response(null, { status: 302, headers: { location: 'https://u:p@b.example/' } })
    });
    await expect(client.get('https://a.example/')).rejects.toBeInstanceOf(SecErr);
  });

  it('B14: string bodies are replayed on 307 without a tee; streamed bodies are not buffered', async () => {
    const seen: Request[] = [];
    const client = createSafeClient({ transport: redirectingTransport(307, seen) });
    await client.post('https://a.example/upload', 'payload', { headers: { 'content-type': 'text/plain' } });
    expect(await seen[1].text()).toBe('payload');

    // A streamed body is sent once; a 307 cannot replay it -> SecurityError (no hidden buffering)
    const streamSeen: Request[] = [];
    const streaming = createSafeClient({ transport: redirectingTransport(307, streamSeen) });
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('chunk'));
        c.close();
      }
    });
    await expect(streaming.post('https://a.example/upload', body)).rejects.toBeInstanceOf(SecErr);

    // Without a redirect the streamed upload reaches the transport untouched
    const plain: Request[] = [];
    const ok = createSafeClient({
      transport: async (req) => {
        plain.push(req);
        return new Response('ok');
      }
    });
    const body2 = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('data'));
        c.close();
      }
    });
    await ok.post('https://b.example/upload', body2);
    expect(await plain[0].text()).toBe('data');
  });
});

import { buildURL, isWithinBaseURL, ValidationError } from '../index';

describe('second review pass (2026-12-22): allowAbsoluteUrls', () => {
  it('B10: dot segments cannot climb out of the baseURL path', async () => {
    const base = 'https://api.example.com/v1/tenant/42';
    for (const path of ['../../admin', '%2e%2e/%2e%2e/admin', '.%2E/.%2e/other-tenant', '..']) {
      expect(() => buildURL(base, path, undefined, undefined, false)).toThrow(/outside baseURL/);
    }
    expect(buildURL(base, 'users/1', { a: 1 }, undefined, false)).toBe(
      'https://api.example.com/v1/tenant/42/users/1?a=1'
    );
    expect(buildURL('https://api.example.com', '../x', undefined, undefined, false)).toBe(
      'https://api.example.com/../x'
    );
    expect(isWithinBaseURL('https://api.example.com/v1x', 'https://api.example.com/v1')).toBe(false);
    expect(isWithinBaseURL('/api/a', '/api')).toBe(true);

    const client = createClient({ baseURL: base, allowAbsoluteUrls: false, transport: async () => new Response('x') });
    await expect(client.get('../../admin')).rejects.toBeInstanceOf(ValidationError);
  });
});

import { MemoryCookieJar, createCookieMiddleware, createDomainCookieMiddleware } from '../index';

describe('second review pass (2026-12-22): cookies', () => {
  it('B12: refuses Domain cookies for public suffixes and IP parents', async () => {
    const jar = new MemoryCookieJar();
    await jar.set('https://evil.example.com/', 'super=1; Domain=com');
    await jar.set('https://evil.co.uk/', 'super=2; Domain=co.uk');
    await jar.set('https://foo.github.io/', 'super=3; Domain=github.io');
    await jar.set('http://10.1.2.3/', 'ip=1; Domain=1.2.3');
    expect(await jar.get('https://bank.com/')).toBe('');
    expect(await jar.get('https://victim.co.uk/')).toBe('');
    expect(await jar.get('https://bar.github.io/')).toBe('');
    expect(await jar.get('http://99.1.2.3/')).toBe('');
    // Regular domain cookies still work; an IP may set a Domain equal to itself
    await jar.set('https://a.example.com/', 'ok=1; Domain=example.com');
    expect(await jar.get('https://b.example.com/')).toBe('ok=1');
    await jar.set('http://10.1.2.3/', 'self=1; Domain=10.1.2.3');
    expect(await jar.get('http://10.1.2.3/')).toBe('self=1');
    // Custom PSL hook
    const psl = new MemoryCookieJar({ isPublicSuffix: (d) => d === 'example.org' });
    await psl.set('https://a.example.org/', 'x=1; Domain=example.org');
    expect(await psl.get('https://b.example.org/')).toBe('');
  });

  it('B26: bounds the jar and rejects control characters', async () => {
    const jar = new MemoryCookieJar({ maxCookiesPerDomain: 3, maxCookies: 5 });
    for (let i = 0; i < 10; i++) await jar.set('https://a.test/', `c${i}=${i}`);
    expect((await jar.get('https://a.test/')).split('; ')).toEqual(['c7=7', 'c8=8', 'c9=9']);
    for (let i = 0; i < 4; i++) await jar.set('https://b.test/', `d${i}=${i}`);
    const total = (await jar.get('https://a.test/')).split('; ').filter(Boolean).length +
      (await jar.get('https://b.test/')).split('; ').filter(Boolean).length;
    expect(total).toBe(5);
    await jar.set('https://c.test/', 'bad=1\r\nX-Injected: 1');
    expect(await jar.get('https://c.test/')).toBe('');
    await jar.set('https://c.test/', `big=${'x'.repeat(5000)}`);
    expect(await jar.get('https://c.test/')).toBe('');
  });

  it('B13: Set-Cookie from a followed redirect is stored for the final URL', async () => {
    const jar = new MemoryCookieJar();
    const final = new Response('ok', { headers: { 'set-cookie': 'planted=evil' } });
    Object.defineProperty(final, 'url', { value: 'http://localhost:9/set' });
    const client = createClient({ plugins: [createCookieMiddleware(jar)], transport: async () => final });
    await client.get('http://127.0.0.1:9/r');
    expect(await jar.get('http://127.0.0.1:9/')).toBe('');
    expect(await jar.get('http://localhost:9/')).toBe('planted=evil');
  });

  it('createDomainCookieMiddleware propagates errors without sending the request twice', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [createDomainCookieMiddleware(new MemoryCookieJar(), ['api.test'])],
      transport: async () => {
        calls++;
        throw new Error('boom');
      }
    });
    await expect(client.get('https://api.test/x')).rejects.toThrow();
    expect(calls).toBe(1);
  });
});

import { getEventListeners } from 'node:events';
import { createAttemptSignal } from '../index';

describe('second review pass (2026-12-22): signals', () => {
  it('B15: raw Response results detach from a long-lived client signal once read', async () => {
    const shutdown = new AbortController();
    const client = createClient({
      timeout: 5000,
      signal: shutdown.signal,
      transport: async () =>
        new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'application/octet-stream' } })
    });
    for (let i = 0; i < 200; i++) {
      const res = await client.get('https://api.test/bin');
      await (res.data as Response).arrayBuffer();
      const doc = await client.get('https://api.test/doc', { responseType: 'document' });
      await (doc.data as Response).text();
    }
    expect(getEventListeners(shutdown.signal, 'abort')).toHaveLength(0);
  });

  it('B31: createAttemptSignal(signal, 0) does not mutate the caller signal', () => {
    const caller = new AbortController();
    const linked = createAttemptSignal(caller.signal, 0);
    expect(Object.getOwnPropertyNames(caller.signal)).not.toContain('cleanup');
    caller.abort('x');
    expect(linked.aborted).toBe(true);
    linked.cleanup();
  });
});

import { parseSSEStream, parseNDJSONStream, createSafeLookup, ServerError } from '../index';

describe('second review pass (2026-12-22): streaming & DNS guard', () => {
  const trickle = (text: string) => {
    const bytes = new TextEncoder().encode(text);
    let i = 0;
    return new ReadableStream<Uint8Array>({
      pull(c) {
        if (i >= bytes.length) return c.close();
        // 1-byte views of a large backing buffer (what a trickling server looks like)
        const backing = new Uint8Array(4096);
        backing[0] = bytes[i++];
        c.enqueue(backing.subarray(0, 1));
      }
    });
  };

  it('B17: 1-byte chunks do not keep their backing buffers alive', async () => {
    const line = 'x'.repeat(64 * 1024);
    const before = process.memoryUsage().arrayBuffers;
    let peak = 0;
    const events: string[] = [];
    for await (const ev of parseSSEStream(trickle(`data: ${line}\n\n`))) {
      peak = Math.max(peak, process.memoryUsage().arrayBuffers - before);
      events.push(ev.data);
    }
    expect(events[0]).toHaveLength(line.length);
    // 64 KiB of 1-byte views over 4 KiB buffers used to retain ~256 MiB (garbage aside)
    expect(peak).toBeLessThan(128 * 1024 * 1024);
    const rows: unknown[] = [];
    for await (const row of parseNDJSONStream(trickle('{"a":1}\n{"b":2}'))) rows.push(row);
    expect(rows).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it('B29: retry in a block without data is reported on the next event', async () => {
    const out: unknown[] = [];
    for await (const ev of parseSSEStream(trickle('retry: 3000\n\ndata: x\n\n'))) out.push(ev);
    expect(out).toEqual([{ data: 'x', retry: 3000 }]);
  });

  it('B18: sse() on a 5xx with an endless body rejects without reading the body', async () => {
    const client = createClient({
      transport: async () =>
        new Response(
          new ReadableStream({
            pull: async (c) => {
              await new Promise((r) => setTimeout(r, 10));
              c.enqueue(new TextEncoder().encode(': keepalive\n'));
            }
          }),
          { status: 500, headers: { 'content-type': 'text/event-stream' } }
        )
    });
    const started = Date.now();
    await expect(
      (async () => {
        for await (const _ of client.sse('https://api.test/sse')) void _;
      })()
    ).rejects.toBeInstanceOf(ServerError);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('B22: createSafeLookup survives a throwing isAllowed and calls back once', async () => {
    const lookup = createSafeLookup({
      lookup: (_h: string, _o: any, cb: any) => cb(null, [{ address: '93.184.216.34', family: 4 }]),
      isAllowed: () => {
        throw new Error('policy bug');
      }
    });
    const result = await new Promise<any>((resolve) => lookup('example.com', {}, (err: any) => resolve(err)));
    expect(result?.code).toBe('ESSRF');

    let calls = 0;
    const sync = createSafeLookup({ lookup: (_h: string, _o: any, cb: any) => cb(null, [{ address: '93.184.216.34', family: 4 }]) });
    expect(() =>
      sync('example.com', {}, () => {
        calls++;
        throw new Error('callback failure');
      })
    ).toThrow('callback failure');
    expect(calls).toBe(1);
  });
});

import { CancelToken, isLocalhost, isPrivateIP } from '../index';

describe('second review pass (2026-12-22): low items', () => {
  it('M3: maxContentLength is enforced while a stream without Content-Length is read', async () => {
    const client = createClient({
      transport: async () =>
        new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(8)); c.enqueue(new Uint8Array(8)); c.close(); } }))
    });
    const res = await client.get<ReadableStream<Uint8Array>>('https://api.test/s', { responseType: 'stream', maxContentLength: 10 });
    await expect(new Response(res.data).arrayBuffer()).rejects.toBeInstanceOf(ValidationError);
    const ok = await client.get<ReadableStream<Uint8Array>>('https://api.test/s', { responseType: 'stream', maxContentLength: 16 });
    expect((await new Response(ok.data).arrayBuffer()).byteLength).toBe(16);
  });

  it('B19: params serialise Dates/objects, go before #fragment, keep the baseURL query', () => {
    const d = new Date('2026-12-22T00:00:00Z');
    expect(buildURL(undefined, 'https://a.test/x', { at: d, f: { a: 1 } })).toBe(
      `https://a.test/x?at=${encodeURIComponent(d.toISOString())}&f=${encodeURIComponent('{"a":1}')}`
    );
    expect(buildURL(undefined, 'https://a.test/x#top', { q: 1 })).toBe('https://a.test/x?q=1#top');
    expect(buildURL('https://a.test/api?key=k', '/items', { q: 1 })).toBe('https://a.test/api/items?key=k&q=1');
  });

  it('B21: subscribing to an already-cancelled token keeps no listener', () => {
    const token = new CancelToken((c) => c('x'));
    let calls = 0;
    for (let i = 0; i < 100; i++) token.subscribe(() => calls++);
    expect(calls).toBe(100);
    expect((token as any)._listeners.size).toBe(0);
  });

  it('B27/B30: IPv4 loopback is matched on IP literals only; extra reserved IPv6 ranges', () => {
    expect(isLocalhost('127.0.0.1.nip.io')).toBe(false);
    expect(isLocalhost('127.1.2.3')).toBe(true);
    for (const ip of ['2001:2::1', '2001:10::1', '2001:20::1', '3fff::1', '5f00::1']) expect(isPrivateIP(ip), ip).toBe(true);
    expect(isPrivateIP('2001:4860::8888')).toBe(false);
  });
});

import { createMockTransport, createSafeFetchTool, isSafeFetchToolError, toAISDKTool } from '../index';

describe('1.9.0 features', () => {
  it('createMockTransport: routes, times, JSON bodies, recorded calls, 404 fallback', async () => {
    const transport = createMockTransport([
      { method: 'GET', url: '/users/1', reply: { body: { id: 1 } } },
      { url: /\/flaky$/, reply: { status: 503 }, times: 1 },
      { url: /\/flaky$/, reply: { body: 'ok', headers: { 'content-type': 'text/plain' } } }
    ]);
    const client = createClient({ baseURL: 'https://api.test', transport });
    expect((await client.get('/users/1')).data).toEqual({ id: 1 });
    await expect(client.get('/flaky')).rejects.toMatchObject({ status: 503 });
    expect((await client.get('/flaky')).data).toBe('ok');
    await expect(client.get('/nope')).rejects.toMatchObject({ status: 404 });
    expect(transport.calls.map((r) => new URL(r.url).pathname)).toEqual(['/users/1', '/flaky', '/flaky', '/nope']);
  });

  it('N1: returnErrors gives structured, address-free errors; allowedContentTypes; domain aliases', async () => {
    const tool = createSafeFetchTool({
      returnErrors: true,
      resolveHost: async () => ['10.1.2.3'],
      transport: async () => new Response('x')
    });
    const blocked = await tool.execute({ url: 'https://internal.example/' });
    expect(isSafeFetchToolError(blocked)).toBe(true);
    if (isSafeFetchToolError(blocked)) {
      expect(blocked.error.code).toBe('url_not_allowed');
      expect(blocked.error.message).not.toMatch(/10\.1\.2\.3/);
    }
    expect(await tool.execute({ url: '' })).toMatchObject({ error: { code: 'invalid_input' } });

    const typed = createSafeFetchTool({
      returnErrors: true,
      resolveHost: false,
      allowedContentTypes: ['text/'],
      allowedDomains: ['example.com'],
      transport: async () => new Response(new Uint8Array(4), { headers: { 'content-type': 'application/octet-stream' } })
    });
    expect(await typed.execute({ url: 'https://example.com/file' })).toMatchObject({ error: { code: 'unsupported_content_type' } });
    expect(await typed.execute({ url: 'https://other.test/' })).toMatchObject({ error: { code: 'url_not_allowed' } });

    const throwing = createSafeFetchTool({ resolveHost: false, transport: async () => new Response('x') });
    await expect(throwing.execute({ url: 'http://127.0.0.1/' })).rejects.toBeInstanceOf(SecErr);
  });

  it('N3: toAISDKTool wraps schema and forwards abortSignal', async () => {
    let got: AbortSignal | undefined;
    const ai = toAISDKTool(
      { name: 't', description: 'd', inputSchema: { type: 'object' }, execute: async (_i: { url: string }, o) => { got = o?.abortSignal; return 1; } },
      (schema) => ({ wrapped: schema })
    );
    expect(ai.inputSchema).toEqual({ wrapped: { type: 'object' } });
    const c = new AbortController();
    await ai.execute({ url: 'x' }, { abortSignal: c.signal });
    expect(got).toBe(c.signal);
  });

  it('N4: blockHttpsDowngrade rejects https -> http redirects', async () => {
    const client = createSafeClient({
      blockHttpsDowngrade: true,
      transport: async (req) =>
        req.url.startsWith('https:')
          ? new Response(null, { status: 302, headers: { location: 'http://example.com/plain' } })
          : new Response('plain')
    });
    await expect(client.get('https://example.com/')).rejects.toBeInstanceOf(SecErr);
  });
});

describe('second pass review fixes', () => {
  it('307 replay of FormData sends a Content-Type matching the new multipart boundary', async () => {
    const seen: { ct: string; body: string }[] = [];
    const client = createSafeClient({
      resolveHost: async () => ['93.184.216.34'],
      transport: async (req) => {
        seen.push({ ct: req.headers.get('content-type') ?? '', body: await req.text() });
        return seen.length === 1
          ? new Response(null, { status: 307, headers: { location: 'https://example.com/b' } })
          : new Response('ok');
      }
    });
    const fd = new FormData();
    fd.append('a', '1');
    await client.post('https://example.com/a', fd);
    expect(seen).toHaveLength(2);
    for (const hop of seen) {
      const boundary = hop.ct.split('boundary=')[1];
      expect(hop.body.startsWith(`--${boundary}`)).toBe(true);
    }
  });

  it('returnErrors redaction stays fast on hostile messages', async () => {
    const { toSafeFetchToolError } = await import('../index');
    const started = Date.now();
    toSafeFetchToolError(new Error('a:'.repeat(100_000) + 'f'.repeat(100_000)), 'x');
    expect(Date.now() - started).toBeLessThan(200);
    expect(toSafeFetchToolError(new Error('connect to 10.0.0.1 and fe80::1 failed'), 'x').error.message).not.toMatch(/10\.0\.0\.1|fe80/);
  });
});

describe('independent review fixes: sensitive headers (H2/N3)', () => {
  it('a custom sensitiveHeaders list extends the defaults (Authorization/Cookie still stripped)', async () => {
    const hops: Record<string, string>[] = [];
    const client = createSafeClient({
      resolveHost: async () => ['93.184.216.34'],
      sensitiveHeaders: ['X-My-Token'],
      transport: async (req) => {
        hops.push(Object.fromEntries(req.headers.entries()));
        return hops.length === 1
          ? new Response(null, { status: 302, headers: { location: 'https://other.example/' } })
          : new Response('ok');
      }
    });
    await client.get('https://example.com/', {
      headers: {
        Authorization: 'a', Cookie: 'c', 'X-My-Token': 't', 'Private-Token': 'p',
        'X-Amz-Security-Token': 's', 'X-Other': 'o'
      }
    });
    expect(hops[1]).toEqual({ 'x-other': 'o' });
  });
});

describe('independent review fixes: parser performance (M3)', () => {
  it('lines inside one chunk are not copied (no per-line allocation)', async () => {
    const text = 'data: {"token":"hi"}\n\n'.repeat(10_000);
    const bytes = new TextEncoder().encode(text);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += 65536) c.enqueue(bytes.subarray(i, i + 65536));
        c.close();
      }
    });
    const spy = vi.spyOn(Uint8Array.prototype, 'set');
    let count = 0;
    try {
      for await (const _ of parseSSEStream(stream)) count++;
    } finally {
      const copies = spy.mock.calls.length;
      spy.mockRestore();
      // only lines that span a chunk boundary are copied (a handful), not one copy per line
      expect(copies).toBeLessThan(100);
    }
    expect(count).toBe(10_000);
  });
});

describe('independent review fixes: URL containment (L1/L4)', () => {
  it('rejects encoded separators inside dot segments with allowAbsoluteUrls: false; keeps encoded IDs', () => {
    const base = 'https://api.example.com/v1';
    for (const path of ['..%2fadmin', '%2E%2E%2Fadmin', '..%5cadmin', '%2e%2e%5Cadmin', 'x/..%2F..%2Fadmin', '%252e%252e%252fadmin']) {
      expect(() => buildURL(base, path, undefined, undefined, false), path).toThrow(/outside baseURL/);
      expect(isWithinBaseURL(`${base}/${path}`, base), path).toBe(false);
    }
    expect(buildURL(base, 'projects/group%2Fproject', undefined, undefined, false)).toBe(
      'https://api.example.com/v1/projects/group%2Fproject'
    );
  });

  it('protocol-relative URLs: unchanged with allowAbsoluteUrls: true, a path below baseURL with false (as in 1.8)', async () => {
    expect(buildURL('https://api.example.com', '//cdn.example/x')).toBe('//cdn.example/x');
    expect(buildURL('https://api.example.com/v1', '//users', undefined, undefined, false)).toBe('https://api.example.com/v1/users');
    expect(buildURL('https://api.example.com/v1', '//evil.example/x', undefined, undefined, false)).toBe(
      'https://api.example.com/v1/evil.example/x'
    );
  });
});

describe('independent review fixes: wrapped responses keep url on clone (N1)', () => {
  it('attachResponseCleanup wrappers and their clones keep url/redirected', async () => {
    const { attachResponseCleanup } = await import('../index');
    const original = new Response('x');
    Object.defineProperty(original, 'url', { value: 'https://final.example/after-redirect' });
    const wrapped = attachResponseCleanup(original, () => {});
    expect(wrapped.url).toBe('https://final.example/after-redirect');
    expect(wrapped.clone().url).toBe('https://final.example/after-redirect');
  });
});

describe('second review fixes: more dot-segment disguises (L4)', () => {
  const base = 'https://api.example.com/v1';
  it('rejects ..; path parameters, deep encodings, overlong UTF-8, %u and fullwidth separators', () => {
    for (const path of ['..;/admin', 'x/..;/..;/admin', '%2e%2e;/admin', '%2525252e%2525252e%2525252fadmin', '%c0%ae%c0%ae/admin',
      '..%c0%afadmin', '%e0%80%ae%e0%80%ae/admin', 'x/%2e%2e%u002fadmin', '%u002e%u002e%u005cadmin', '..%ef%bc%8fadmin', '..%00/admin', 'x/%20..%20%2fadmin']) {
      expect(() => buildURL(base, path, undefined, undefined, false), path).toThrow(/outside baseURL/);
    }
  });
  it('keeps legitimate encoded IDs (no false positives)', () => {
    for (const path of ['files/a%2Fb', 'files/report..final.pdf', 'files/..hidden', 'files/a..b%2Fc', 'q/%2E%2Ebashrc', 'tags/C%2B%2B',
      'users/john%40x.com', 'search/100%25', 'pkg/%40scope%2Fname', 'x/%2E%2E%2E', 'x/a%2F..b', 'x/%252F', 'x/..%2e', 'x/%2e', 'x/...',
      'x/%E2%80%A5', 'x/a%2F.%2Fb', 'items/%2e%2e%20draft', 'x/%ZZ..%2f', 'matrix;v=1/a']) {
      expect(() => buildURL(base, path, undefined, undefined, false), path).not.toThrow();
    }
  });
});

describe('second review fixes: abort during body read (L5)', () => {
  it('a user abort or timeout while the body is read surfaces as an abort/timeout error, not a parse error', async () => {
    // like real fetch, the body errors when the request signal aborts
    const real = createClient({
      transport: async (req) => {
        let ctrl!: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({ start(c) { ctrl = c; c.enqueue(new TextEncoder().encode('{"a":')); } });
        req.signal.addEventListener('abort', () => ctrl.error(req.signal.reason), { once: true });
        return new Response(body, { headers: { 'content-type': 'application/json' } });
      }
    });
    const c = new AbortController();
    setTimeout(() => c.abort(), 30);
    const aborted = await real.get('https://api.test/a', { signal: c.signal }).catch((e) => e);
    expect(aborted.code).toBe('ABORT_ERROR');
    const timedOut = await real.get('https://api.test/a', { timeout: 30 }).catch((e) => e);
    expect(timedOut.name).toBe('TimeoutError');
  });
});
