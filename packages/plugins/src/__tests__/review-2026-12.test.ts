import { describe, it, expect } from 'vitest';
import { createClient } from '@advanced-client-fetch/core';
import {
  dedupe,
  dedupeWithBody,
  defaultDedupeKeyGenerator,
  cache,
  cacheWithSWR,
  circuitBreaker
} from '../index';

const delayed = (body: string, ms = 5) =>
  new Promise<Response>((resolve) => setTimeout(() => resolve(new Response(body)), ms));

describe('dedupe default key (review 2026-12)', () => {
  it('never merges concurrent GETs that carry different credentials', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [dedupe()],
      transport: async (req) => {
        calls++;
        return delayed(`for:${req.headers.get('authorization')}`);
      }
    });
    const [alice, bob, alice2] = await Promise.all([
      client.text('https://api.example.com/me', { headers: { Authorization: 'Bearer alice' } }),
      client.text('https://api.example.com/me', { headers: { Authorization: 'Bearer bob' } }),
      client.text('https://api.example.com/me', { headers: { Authorization: 'Bearer alice' } })
    ]);
    expect(alice.data).toBe('for:Bearer alice');
    expect(bob.data).toBe('for:Bearer bob');
    expect(alice2.data).toBe('for:Bearer alice');
    expect(calls).toBe(2);
  });

  it('separates cookies, API keys and Accept, and never exposes raw header values in the key', () => {
    const key = (headers: Record<string, string>) =>
      defaultDedupeKeyGenerator(new Request('https://api.example.com/x', { headers }));
    expect(key({ cookie: 'sid=1' })).not.toBe(key({ cookie: 'sid=2' }));
    expect(key({ 'x-api-key': 'a' })).not.toBe(key({ 'x-api-key': 'b' }));
    expect(key({ accept: 'application/json' })).not.toBe(key({ accept: 'text/html' }));
    expect(key({ 'x-trace': '1' })).toBe(key({ 'x-trace': '2' }));
    expect(key({ authorization: 'Bearer super-secret' })).not.toContain('super-secret');
  });

  it('dedupeWithBody also keys on credentials', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [dedupeWithBody()],
      transport: async () => {
        calls++;
        return delayed(`r${calls}`);
      }
    });
    await Promise.all([
      client.post('https://api.example.com/q', { a: 1 }, { headers: { Authorization: 'Bearer a' } }),
      client.post('https://api.example.com/q', { a: 1 }, { headers: { Authorization: 'Bearer b' } })
    ]);
    expect(calls).toBe(2);
  });
});


describe('cache (review 2026-12)', () => {
  it('cache() never serves a 206 partial response to a full GET', async () => {
    const client = createClient({
      plugins: [cache()],
      transport: async (req) =>
        req.headers.has('range')
          ? new Response('par', { status: 206, headers: { 'content-range': 'bytes 0-2/10' } })
          : new Response('full-body!', { status: 200 })
    });
    await client.get('https://e.com/file', { headers: { Range: 'bytes=0-2' } });
    const full = await client.get('https://e.com/file', { responseType: 'text' });
    expect(full.status).toBe(200);
    expect(full.data).toBe('full-body!');
  });

  it('cacheWithSWR() does not store no-cache / max-age=0 responses', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cacheWithSWR()],
      transport: async () => {
        calls++;
        return new Response(`v${calls}`, { headers: { 'cache-control': 'no-cache, max-age=0' } });
      }
    });
    await client.get('https://e.com/a', { responseType: 'text' });
    const r2 = await client.get('https://e.com/a', { responseType: 'text' });
    expect(calls).toBe(2);
    expect(r2.data).toBe('v2');
  });

  it('cacheWithSWR() keeps Vary variants apart', async () => {
    const client = createClient({
      plugins: [cacheWithSWR()],
      transport: async (req) =>
        new Response(req.headers.get('accept-language') ?? '', { headers: { vary: 'Accept-Language' } })
    });
    await client.get('https://e.com/v', { headers: { 'Accept-Language': 'tr' }, responseType: 'text' });
    const en = await client.get('https://e.com/v', {
      headers: { 'Accept-Language': 'en' },
      responseType: 'text'
    });
    const tr = await client.get('https://e.com/v', {
      headers: { 'Accept-Language': 'tr' },
      responseType: 'text'
    });
    expect(en.data).toBe('en');
    expect(tr.data).toBe('tr');
  });

  it('cacheWithSWR() shortens freshness to max-age', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [cacheWithSWR({ ttl: 60000, staleWhileRevalidate: false })],
      transport: async () => {
        calls++;
        return new Response(`v${calls}`, { headers: { 'cache-control': 'max-age=0, must-revalidate' } });
      }
    });
    await client.get('https://e.com/m', { responseType: 'text' });
    await client.get('https://e.com/m', { responseType: 'text' });
    expect(calls).toBe(2);
  });
});

describe('circuitBreaker (review 2026-12)', () => {
  it('is keyed per origin and does not keep healthy or unbounded entries', async () => {
    const storage = new Map();
    const client = createClient({
      validateStatus: () => true,
      plugins: [circuitBreaker({ failureThreshold: 1000, window: 1000, resetTimeout: 1000, storage, maxEntries: 50 })],
      transport: async (req) => new Response('x', { status: req.url.includes('fail') ? 503 : 200 })
    });
    for (let i = 0; i < 200; i++) {
      await client.get(`https://h${i}.example.com/fail?id=${i}`);
    }
    expect(storage.size).toBeLessThanOrEqual(50);
    await client.get('https://ok.example.com/a');
    expect(storage.has('https://ok.example.com')).toBe(false);
  });

  it('only the half-open probe may close the circuit', async () => {
    const states: string[] = [];
    let mode: 'slow-ok' | 'fail' | 'hang' = 'fail';
    const client = createClient({
      plugins: [
        circuitBreaker({
          failureThreshold: 2,
          window: 10000,
          resetTimeout: 10,
          onStateChange: (_k, s) => states.push(s)
        })
      ],
      transport: async () => {
        const m = mode;
        if (m === 'fail') return new Response('x', { status: 500 });
        if (m === 'hang') {
          await new Promise((r) => setTimeout(r, 120));
          return new Response('x', { status: 500 });
        }
        await new Promise((r) => setTimeout(r, 60));
        return new Response('ok');
      }
    });
    await client.get('https://e.com/f0').catch(() => {});
    mode = 'slow-ok';
    const slow = client.get('https://e.com/slow');
    await new Promise((r) => setTimeout(r, 1));
    mode = 'fail';
    await client.get('https://e.com/f').catch(() => {});
    await new Promise((r) => setTimeout(r, 15));
    mode = 'hang';
    const probe = client.get('https://e.com/probe').catch(() => {});
    await slow;
    expect(states).toEqual(['open', 'half-open']);
    await probe;
    expect(states).toEqual(['open', 'half-open', 'open']);
  });
});
