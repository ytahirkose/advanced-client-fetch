import { describe, it, expect, vi } from 'vitest';
import {
  createClient,
  ClientError,
  ServerError,
  NetworkError,
  AdvancedClientFetchAbortError,
  isSafeUrl,
  validateUrlForSSRF,
  isPrivateIP,
  isLocalhost,
  createSecurityMiddleware
} from '../index';

describe('@advanced-client-fetch/core', () => {
  it('performs GET and POST requests with query params, headers, and credentials', async () => {
    const seen: Request[] = [];
    const client = createClient({
      baseURL: 'https://api.example.com',
      headers: { 'x-app': 'test' },
      withCredentials: true,
      transport: async (req) => {
        seen.push(req);
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
    });

    const getRes = await client.get<any>('/users', { query: { page: 2, tag: ['a', 'b'] } });
    expect(getRes.status).toBe(200);
    expect(getRes.data).toEqual({ ok: true });
    expect(seen[0].url).toBe('https://api.example.com/users?page=2&tag=a&tag=b');
    expect(seen[0].headers.get('x-app')).toBe('test');
    expect(seen[0].credentials).toBe('include');

    await client.post('/users', { name: 'Alice' });
    expect(seen[1].method).toBe('POST');
    expect(seen[1].headers.get('content-type')).toContain('application/json');
    expect(await seen[1].text()).toBe(JSON.stringify({ name: 'Alice' }));
  });

  it('supports async request and response interceptors', async () => {
    const client = createClient({
      baseURL: 'https://api.example.com',
      interceptors: {
        request: [
          async (req) => {
            const headers = new Headers(req.headers);
            headers.set('authorization', 'Bearer secret');
            return new Request(req, { headers });
          }
        ],
        response: [
          async (res) => ({ ...res, data: { wrapped: res.data } })
        ]
      },
      transport: async (req) => {
        expect(req.headers.get('authorization')).toBe('Bearer secret');
        return new Response(JSON.stringify({ id: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
    });

    const res = await client.get<any>('/item');
    expect(res.data).toEqual({ wrapped: { id: 1 } });
  });

  it('handles 204 No Content and empty JSON responses without crashing', async () => {
    const client = createClient({
      baseURL: 'https://api.example.com',
      transport: async (req) => {
        if (req.url.endsWith('/empty-json')) {
          return new Response('', { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response(null, { status: 204 });
      }
    });

    const res204 = await client.delete<any>('/item/1');
    expect(res204.status).toBe(204);
    expect(res204.data).toBeUndefined();

    const resEmptyJson = await client.get<any>('/empty-json');
    expect(resEmptyJson.data).toBeUndefined();
  });

  it('throws ClientError on 4xx and ServerError on 5xx', async () => {
    const client = createClient({
      baseURL: 'https://api.example.com',
      transport: async (req) =>
        new Response('err', { status: req.url.endsWith('/404') ? 404 : 503 })
    });

    await expect(client.get('/404')).rejects.toBeInstanceOf(ClientError);
    await expect(client.get('/503')).rejects.toBeInstanceOf(ServerError);
  });

  it('preserves AbortError instead of wrapping in NetworkError', async () => {
    const controller = new AbortController();
    const client = createClient({
      baseURL: 'https://api.example.com',
      transport: async (req) => {
        if (req.signal.aborted) {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          throw err;
        }
        return new Response('ok');
      }
    });

    controller.abort();
    await expect(client.get('/abort', { signal: controller.signal })).rejects.toBeInstanceOf(
      AdvancedClientFetchAbortError
    );

    const netClient = createClient({
      baseURL: 'https://api.example.com',
      transport: async () => {
        throw new Error('ECONNRESET');
      }
    });
    await expect(netClient.get('/fail')).rejects.toBeInstanceOf(NetworkError);
  });

  it('enforces SSRF protection accurately including IPv6 and exact/subdomain matching', async () => {
    expect(isPrivateIP('[::1]')).toBe(true);
    expect(isPrivateIP('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateIP('169.254.169.254')).toBe(true);
    expect(isLocalhost('[::1]')).toBe(true);

    expect(validateUrlForSSRF('https://api.example.com/data')).toBe(true);
    expect(isSafeUrl('https://api.example.com/data')).toBe(true);
    expect(isSafeUrl('http://[::ffff:127.0.0.1]/admin')).toBe(false);
    expect(isSafeUrl('http://[::ffff:169.254.169.254]/latest/meta-data/')).toBe(false);
    expect(validateUrlForSSRF('http://[::1]:8080/admin')).toBe(false);
    expect(validateUrlForSSRF('http://127.0.0.1/admin', { allowLocalhost: true, allowPrivateIPs: true })).toBe(true);

    // Subdomain bypass attempt must fail
    expect(
      validateUrlForSSRF('https://example.com.evil.org/steal', {
        allowedHosts: ['example.com']
      })
    ).toBe(false);
    expect(
      validateUrlForSSRF('https://sub.example.com/ok', {
        allowedHosts: ['example.com']
      })
    ).toBe(true);

    const transport = vi.fn(async () => new Response('ok'));
    const secureClient = createClient({
      plugins: [createSecurityMiddleware({ allowedHosts: ['example.com'] })],
      transport
    });
    await expect(secureClient.get('https://evil.org/x')).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });
});
