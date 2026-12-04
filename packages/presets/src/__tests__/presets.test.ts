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
});
