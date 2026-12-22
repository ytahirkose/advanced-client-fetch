import { describe, it, expect, vi, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  createClient,
  createSafeClient,
  createSafeFetchTool,
  createSafeLookup,
  isIPAddress,
  toAnthropicTool,
  toOpenAITool,
  ValidationError,
  buildURL,
  type StandardSchemaV1,
  type LookupFunction
} from '../index';

afterEach(() => {
  vi.unstubAllGlobals();
});

const hangingBody = (onCancel: () => void, first?: string) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      if (first) controller.enqueue(new TextEncoder().encode(first));
    },
    pull() {
      return new Promise(() => {});
    },
    cancel() {
      onCancel();
    }
  });

describe('streamed bodies keep the caller signal linked (review 2026-12)', () => {
  it('aborting after the headers arrived still aborts the fetch when a timeout is set', async () => {
    let transportSignal: AbortSignal | undefined;
    const client = createClient({
      timeout: 5000,
      transport: async (req) => {
        transportSignal = req.signal;
        return new Response(hangingBody(() => {}), { status: 200 });
      }
    });
    const controller = new AbortController();
    const res = await client.stream('https://x.test/', { signal: controller.signal });
    expect(res.data).toBeInstanceOf(ReadableStream);
    expect(transportSignal!.aborted).toBe(false);
    controller.abort();
    expect(transportSignal!.aborted).toBe(true);
  });

  it('detaches the listener once the stream is fully read', async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const client = createClient({
      timeout: 5000,
      transport: async () => new Response('hello', { status: 200 })
    });
    const res = await client.stream('https://x.test/', { signal: controller.signal });
    expect(remove).not.toHaveBeenCalled();
    expect(await new Response(res.data).text()).toBe('hello');
    expect(remove).toHaveBeenCalled();
  });

  it('client.sse supports POST bodies (LLM streaming APIs)', async () => {
    let seen: Request | undefined;
    const client = createClient({
      transport: async (req) => {
        seen = req;
        return new Response('data: {"delta":"Hi"}\n\ndata: [DONE]\n\n', {
          headers: { 'content-type': 'text/event-stream' }
        });
      }
    });
    const events: string[] = [];
    for await (const evt of client.sse('https://llm.test/v1/chat', {
      method: 'POST',
      body: { stream: true }
    })) {
      events.push(evt.data);
    }
    expect(events).toEqual(['{"delta":"Hi"}']);
    expect(seen!.method).toBe('POST');
    expect(seen!.headers.get('accept')).toBe('text/event-stream');
    expect(await seen!.text()).toBe('{"stream":true}');
  });
});

describe('createSafeFetchTool deadline (review 2026-12)', () => {
  it('timeoutMs covers the body: a server that stalls after the headers is aborted', async () => {
    let cancelled = false;
    const tool = createSafeFetchTool({
      resolveHost: async () => ['93.184.216.34'],
      timeoutMs: 80,
      transport: async () =>
        new Response(hangingBody(() => (cancelled = true), 'partial'), {
          status: 200,
          headers: { 'content-type': 'text/plain' }
        })
    });
    const started = Date.now();
    await expect(tool.execute({ url: 'https://example.com/' })).rejects.toMatchObject({
      name: 'TimeoutError'
    });
    expect(Date.now() - started).toBeLessThan(2000);
    await new Promise((r) => setTimeout(r, 10));
    expect(cancelled).toBe(true);
  });

  it('accepts a per-call abortSignal (Vercel AI SDK style)', async () => {
    const tool = createSafeFetchTool({
      resolveHost: async () => ['93.184.216.34'],
      transport: async () =>
        new Response(hangingBody(() => {}), { headers: { 'content-type': 'text/plain' } })
    });
    const controller = new AbortController();
    const pending = tool.execute({ url: 'https://example.com/' }, { abortSignal: controller.signal });
    setTimeout(() => controller.abort(new Error('user cancelled')), 20);
    await expect(pending).rejects.toThrow('user cancelled');
  });

  it('converts to Anthropic and OpenAI tool shapes', () => {
    const tool = createSafeFetchTool();
    expect(toAnthropicTool(tool)).toEqual({
      name: 'fetch_url',
      description: tool.description,
      input_schema: tool.inputSchema
    });
    expect(toOpenAITool(tool, { strict: true })).toEqual({
      type: 'function',
      function: {
        name: 'fetch_url',
        description: tool.description,
        parameters: tool.inputSchema,
        strict: true
      }
    });
    expect(toOpenAITool(tool).function).not.toHaveProperty('strict');
  });
});

describe('allowAbsoluteUrls (review 2026-12)', () => {
  const makeClient = (allowAbsoluteUrls?: boolean) => {
    const seen: string[] = [];
    const client = createClient({
      baseURL: 'https://api.example.com/v1',
      headers: { authorization: 'Bearer secret' },
      ...(allowAbsoluteUrls !== undefined ? { allowAbsoluteUrls } : {}),
      transport: async (req) => {
        seen.push(req.url);
        return new Response('ok');
      }
    });
    return { client, seen };
  };

  it('default keeps axios/fetch semantics (absolute URL replaces baseURL)', async () => {
    const { client, seen } = makeClient();
    await client.get('https://evil.example.net/steal');
    expect(seen[0]).toBe('https://evil.example.net/steal');
  });

  it('false keeps every URL below baseURL so default credentials cannot leak', async () => {
    const { client, seen } = makeClient(false);
    await client.get('https://evil.example.net/steal');
    // since 1.9.0 a protocol-relative URL is rejected (it used to be treated as a path below baseURL)
    await expect(client.get('//evil.example.net/steal')).rejects.toMatchObject({ name: 'ValidationError' });
    await client.get('/users', { query: { page: 1 } });
    expect(seen).toEqual([
      'https://api.example.com/v1/https://evil.example.net/steal',
      'https://api.example.com/v1/users?page=1'
    ]);
  });

  it('can be overridden per request and is exposed on buildURL', async () => {
    const { client, seen } = makeClient(false);
    await client.get('https://other.example.com/x', { allowAbsoluteUrls: true });
    expect(seen[0]).toBe('https://other.example.com/x');
    expect(buildURL('https://a.test', 'https://b.test/x', undefined, undefined, false)).toBe(
      'https://a.test/https://b.test/x'
    );
  });
});

describe('fetchOptions (review 2026-12)', () => {
  it('forwards merged fetchOptions to the transport and drops client-controlled keys', async () => {
    const calls: unknown[] = [];
    const dispatcher = { name: 'agent' };
    const client = createClient({
      fetchOptions: { dispatcher, cache: 'no-store', redirect: 'follow' } as any,
      transport: async (_req, init) => {
        calls.push(init);
        return new Response('ok');
      }
    });
    await client.get('https://x.test/', {
      fetchOptions: { keepalive: true, signal: new AbortController().signal } as any
    });
    expect(calls[0]).toEqual({ dispatcher, cache: 'no-store', keepalive: true });
  });

  it('default transport passes fetchOptions as the fetch init', async () => {
    const fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    const dispatcher = { name: 'agent' };
    const client = createClient({ fetchOptions: { dispatcher } });
    await client.get('https://x.test/');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as unknown[])[1]).toEqual({ dispatcher });

    await createClient().get('https://x.test/');
    expect((fetchMock.mock.calls[1] as unknown[]).length).toBe(1);
  });

  it('reaches every SSRF redirect hop', async () => {
    const inits: unknown[] = [];
    const client = createSafeClient({
      fetchOptions: { dispatcher: 'pinned' },
      transport: async (req, init) => {
        inits.push(init);
        if (req.url.endsWith('/start')) {
          return new Response(null, { status: 302, headers: { location: '/end' } });
        }
        return new Response('done');
      }
    });
    const res = await client.text('https://public.example.com/start');
    expect(res.data).toBe('done');
    expect(inits).toEqual([{ dispatcher: 'pinned' }, { dispatcher: 'pinned' }]);
  });
});

describe('Standard Schema response validation (review 2026-12)', () => {
  const userSchema: StandardSchemaV1<unknown, { id: number }> = {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (value) =>
        value && typeof (value as any).id === 'number'
          ? { value: { id: (value as any).id } }
          : { issues: [{ message: 'Expected number', path: ['id'] }] }
    }
  };
  const jsonClient = (body: unknown) =>
    createClient({
      transport: async () =>
        new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
    });

  it('returns the schema output on success', async () => {
    const res = await jsonClient({ id: 1, extra: true }).get<{ id: number }>('https://x.test/', {
      schema: userSchema
    });
    expect(res.data).toEqual({ id: 1 });
  });

  it('rejects with a ValidationError carrying the issues', async () => {
    const error = await jsonClient({ id: 'nope' })
      .get('https://x.test/', { schema: userSchema })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.field).toBe('schema');
    expect(error.message).toContain('id: Expected number');
    expect(error.value).toEqual([{ message: 'Expected number', path: ['id'] }]);
  });

  it('rejects objects that are not Standard Schema validators', async () => {
    await expect(
      jsonClient({}).get('https://x.test/', { schema: {} as any })
    ).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('createSafeLookup (review 2026-12)', () => {
  const fakeDns =
    (table: Record<string, Array<{ address: string; family: number }>>): LookupFunction =>
    (hostname, _opts, cb) =>
      setTimeout(() => cb(null, table[hostname] ?? []), 0);
  const call = (lookup: ReturnType<typeof createSafeLookup>, host: string, opts: any) =>
    new Promise<{ err: any; address: any; family: any }>((resolve) =>
      lookup(host, opts, (err, address, family) => resolve({ err, address, family }))
    );

  const table = {
    'public.test': [{ address: '93.184.216.34', family: 4 }],
    'mixed.test': [
      { address: '93.184.216.34', family: 4 },
      { address: '::ffff:169.254.169.254', family: 6 }
    ],
    'loop.test': [{ address: '127.0.0.1', family: 4 }],
    'private.test': [{ address: '10.0.0.5', family: 4 }]
  };

  it('returns the single-address form or the all:true array form', async () => {
    const lookup = createSafeLookup({ lookup: fakeDns(table) });
    expect(await call(lookup, 'public.test', {})).toEqual({
      err: null,
      address: '93.184.216.34',
      family: 4
    });
    const all = await call(lookup, 'public.test', { all: true });
    expect(all.address).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('blocks when ANY resolved address is private, mapped, loopback or empty', async () => {
    const onBlocked = vi.fn();
    const lookup = createSafeLookup({ lookup: fakeDns(table), onBlocked });
    for (const host of ['mixed.test', 'loop.test', 'private.test', 'nothing.test']) {
      const { err } = await call(lookup, host, { all: true });
      expect(err?.code).toBe('ESSRF');
    }
    expect(onBlocked).toHaveBeenCalledWith({
      hostname: 'mixed.test',
      address: '::ffff:169.254.169.254',
      family: 6
    });
  });

  it('honours allowPrivateIPs / allowLocalhost / isAllowed and the (host, cb) call form', async () => {
    const lookup = createSafeLookup({
      lookup: fakeDns(table),
      allowPrivateIPs: true,
      allowLocalhost: true,
      isAllowed: (address) => address !== '10.0.0.5'
    });
    expect((await call(lookup, 'loop.test', {})).err).toBeNull();
    expect((await call(lookup, 'private.test', {})).err?.code).toBe('ESSRF');
    await new Promise<void>((resolve) =>
      lookup('public.test', (err, address) => {
        expect(err).toBeNull();
        expect(address).toBe('93.184.216.34');
        resolve();
      })
    );
  });

  it('blocks a real socket connection to localhost at connect time (default node:dns)', async () => {
    const server = http.createServer((_req, res) => res.end('secret'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;
    const get = (lookup: any) =>
      new Promise<{ code?: string; body?: string }>((resolve) => {
        const req = http.get({ host: 'localhost', port, path: '/', lookup, family: 4 }, (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => resolve({ body }));
        });
        req.on('error', (e: any) => resolve({ code: e.code }));
      });
    try {
      expect(await get(createSafeLookup())).toEqual({ code: 'ESSRF' });
      expect(await get(createSafeLookup({ allowLocalhost: true }))).toEqual({ body: 'secret' });
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('isIPAddress recognises literals only', () => {
    expect(isIPAddress('10.0.0.1')).toBe(true);
    expect(isIPAddress('[::1]')).toBe(true);
    expect(isIPAddress('::ffff:7f00:1')).toBe(true);
    expect(isIPAddress('example.com')).toBe(false);
  });
});

describe('allowLocalhost / allowPrivateIPs are independent (review 2026-12)', () => {
  it('allowLocalhost alone allows loopback literals but not other private ranges', async () => {
    const { validateUrlForSSRF } = await import('../index');
    expect(validateUrlForSSRF('http://127.0.0.1:3000/', { allowLocalhost: true })).toBe(true);
    expect(validateUrlForSSRF('http://[::1]/', { allowLocalhost: true })).toBe(true);
    expect(validateUrlForSSRF('http://10.0.0.1/', { allowLocalhost: true })).toBe(false);
    expect(validateUrlForSSRF('http://127.0.0.1/', { allowPrivateIPs: true })).toBe(false);
    expect(validateUrlForSSRF('http://10.0.0.1/', { allowPrivateIPs: true })).toBe(true);
    expect(validateUrlForSSRF('http://127.0.0.1/')).toBe(false);
  });
});

describe('connect-time SSRF errors are typed (review 2026-12)', () => {
  it('maps an ESSRF cause from the transport to SecurityError', async () => {
    const { SecurityError } = await import('../index');
    const client = createClient({
      transport: async () => {
        const inner = Object.assign(new Error('SSRF protection: x resolves to 10.0.0.1'), { code: 'ESSRF' });
        throw Object.assign(new TypeError('fetch failed'), { cause: inner });
      }
    });
    const error = await client.get('https://x.test/').catch((e) => e);
    expect(error).toBeInstanceOf(SecurityError);
    expect(error.type).toBe('ssrf');
    expect(error.message).toContain('10.0.0.1');
  });
});
