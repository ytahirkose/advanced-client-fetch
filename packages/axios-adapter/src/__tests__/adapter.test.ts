import { describe, it, expect } from 'vitest';
import { createAxiosAdapter } from '../index';

describe('advanced-client-fetch-axios-adapter', () => {
  it('supports HTTP methods, request/response interceptors modifying URL/data, and transforms', async () => {
    const seen: Request[] = [];
    const api = createAxiosAdapter({
      baseURL: 'https://api.example.com',
      transformRequest: [
        (data) => (typeof data === 'object' && data !== null ? { ...data, added: true } : data)
      ],
      transformResponse: [
        (data) => (typeof data === 'object' && data !== null ? { ...(data as any), transformed: true } : data)
      ],
      transport: async (req) => {
        seen.push(req);
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
    });

    const reqId = api.interceptors.request.use((config) => ({
      ...config,
      url: `${config.url}?intercepted=1`,
      headers: { ...config.headers, 'x-token': 'abc' }
    }));

    const res = await api.post('/items', { name: 'Widget' });
    expect(seen[0].url).toBe('https://api.example.com/items?intercepted=1');
    expect(seen[0].headers.get('x-token')).toBe('abc');
    expect(await seen[0].json()).toEqual({ name: 'Widget', added: true });
    expect(res.data).toEqual({ ok: true, transformed: true });

    api.interceptors.request.eject(reqId);
  });

  it('preserves HTTP response status in error interceptors', async () => {
    const api = createAxiosAdapter({
      baseURL: 'https://api.example.com',
      transport: async () => new Response('Not Found', { status: 404, statusText: 'Not Found' })
    });

    let capturedStatus: number | undefined;
    api.interceptors.response.use(undefined, (err) => {
      capturedStatus = err.response?.status;
      return err;
    });

    await expect(api.get('/missing')).rejects.toMatchObject({
      isAxiosError: true,
      response: { status: 404 }
    });
    expect(capturedStatus).toBe(404);
  });

  it('supports real CancelToken.source().cancel() cancellation', async () => {
    const api = createAxiosAdapter({
      baseURL: 'https://api.example.com',
      transport: async (req) => {
        if (req.signal.aborted) {
          const err = new Error('Canceled');
          err.name = 'AbortError';
          throw err;
        }
        return new Response('ok');
      }
    });

    const source = api.CancelToken.source();
    source.cancel('user aborted');

    await expect(
      api.get('/cancel', { cancelToken: source.token })
    ).rejects.toMatchObject({
      code: 'ABORTED',
      isAxiosError: true
    });
  });

  it('creates isolated instances via .create()', () => {
    const api = createAxiosAdapter({ baseURL: 'https://a.example.com', timeout: 5000 });
    const child = api.create({ baseURL: 'https://b.example.com' });

    expect(api.defaults.baseURL).toBe('https://a.example.com');
    expect(child.defaults.baseURL).toBe('https://b.example.com');
    expect(child.defaults.timeout).toBe(5000);
  });
});
