import { describe, it, expect } from 'vitest';
import {
  createNodeClient,
  createEdgeClient,
  createBrowserClient,
  createDenoClient,
  createBunClient
} from '../index';

describe('@advanced-client-fetch/presets', () => {
  it('creates platform preset clients cleanly', async () => {
    const transport = async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });

    const clients = [
      createNodeClient({ baseURL: 'https://api.example.com', transport, cache: false, dedupe: false }),
      createEdgeClient({ baseURL: 'https://api.example.com', transport }),
      createBrowserClient({ baseURL: 'https://api.example.com', transport }),
      createDenoClient({ baseURL: 'https://api.example.com', transport }),
      createBunClient({ baseURL: 'https://api.example.com', transport })
    ];

    for (const client of clients) {
      const res = await client.get<any>('/ping');
      expect(res.data).toEqual({ ok: true });
    }
  });

  it('default dedupe never replays POST/PUT responses and does not cache completed GETs', async () => {
    let calls = 0;
    const transport = async () => new Response(`r${++calls}`);
    const factories = [createNodeClient, createEdgeClient, createBrowserClient, createDenoClient, createBunClient];
    for (const factory of factories) {
      calls = 0;
      const client = (factory as any)({ baseURL: 'https://api.example.com', transport, cache: false, retry: false });
      await client.post('/orders', { item: 1 });
      await client.post('/orders', { item: 1 });
      await client.put('/orders/1', { item: 1 });
      await client.put('/orders/1', { item: 1 });
      expect(calls).toBe(4);
      await client.get('/items');
      const second = await client.get('/items');
      expect(second.data).toBe('r6');
    }
  });

  it('browser preset does not send a User-Agent header (would force CORS preflights)', async () => {
    let ua: string | null = 'unset';
    const client = createBrowserClient({
      transport: async (req) => {
        ua = req.headers.get('user-agent');
        return new Response('ok');
      }
    });
    await client.get('https://api.example.com/');
    expect(ua).toBeNull();
  });
});
