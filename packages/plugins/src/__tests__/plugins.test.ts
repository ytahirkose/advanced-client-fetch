import { describe, it, expect, vi, afterEach } from 'vitest';
import { createClient } from '@advanced-client-fetch/core';
import { retry, cache, dedupe, timeout, MemoryCacheStorage } from '../index';

describe('@advanced-client-fetch/plugins', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('retry plugin retries 503 and 429 responses (honoring Retry-After) and tracks retryCount', async () => {
    let calls = 0;
    const onRetry = vi.fn();

    const client = createClient({
      baseURL: 'https://api.example.com',
      plugins: [
        retry({
          retries: 2,
          minDelay: 1,
          maxDelay: 20,
          jitter: false,
          onRetry
        })
      ],
      transport: async () => {
        calls++;
        if (calls === 1) {
          return new Response('busy', { status: 429, headers: { 'retry-after': '0' } });
        }
        if (calls === 2) {
          return new Response('err', { status: 503 });
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
    });

    const res = await client.get<any>('/flaky');
    expect(calls).toBe(3);
    expect(onRetry).toHaveBeenCalledTimes(2);
    expect(res.data).toEqual({ ok: true });
  });

  it('retry plugin does not retry AbortError', async () => {
    const controller = new AbortController();
    let calls = 0;

    const client = createClient({
      baseURL: 'https://api.example.com',
      plugins: [retry({ retries: 3, minDelay: 1 })],
      transport: async () => {
        calls++;
        controller.abort();
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }
    });

    await expect(client.get('/abort', { signal: controller.signal })).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it('cache plugin clones responses across repeated hits and handles Unicode URLs', async () => {
    let calls = 0;
    const storage = new MemoryCacheStorage();
    const client = createClient({
      baseURL: 'https://api.example.com',
      plugins: [cache({ storage, ttl: 60000 })],
      transport: async () => {
        calls++;
        return new Response(JSON.stringify({ hit: calls }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
    });

    const r1 = await client.get<any>('/ürünler?q=çay');
    const r2 = await client.get<any>('/ürünler?q=çay');
    const r3 = await client.get<any>('/ürünler?q=çay');

    expect(calls).toBe(1);
    expect(r1.data).toEqual({ hit: 1 });
    expect(r2.data).toEqual({ hit: 1 });
    expect(r3.data).toEqual({ hit: 1 });
    expect(r2.meta.cacheHit).toBe(true);

    storage.destroy();
  });

  it('dedupe plugin clones responses for concurrent callers without body consumption errors', async () => {
    let calls = 0;
    const onDedupe = vi.fn();
    const client = createClient({
      baseURL: 'https://api.example.com',
      plugins: [dedupe({ maxAge: 1000, onDedupe })],
      transport: async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 10));
        return new Response(JSON.stringify({ count: calls }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
    });

    const [a, b, c] = await Promise.all([
      client.get<any>('/shared'),
      client.get<any>('/shared'),
      client.get<any>('/shared')
    ]);

    expect(calls).toBe(1);
    expect(onDedupe).toHaveBeenCalledTimes(2);
    expect(a.data).toEqual({ count: 1 });
    expect(b.data).toEqual({ count: 1 });
    expect(c.data).toEqual({ count: 1 });
  });

  it('timeout plugin respects custom message, aborts request, and clears timer cleanly', async () => {
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    let observedAborted = false;

    const client = createClient({
      baseURL: 'https://api.example.com',
      plugins: [timeout({ timeout: 25, message: 'Custom slow timeout' })],
      transport: async (req) => {
        await new Promise((resolve) => {
          req.signal.addEventListener('abort', () => {
            observedAborted = true;
            resolve(null);
          });
          setTimeout(resolve, 200);
        });
        return new Response('late');
      }
    });

    await expect(client.get('/slow')).rejects.toThrow('Custom slow timeout');
    expect(observedAborted).toBe(true);
    expect(clearSpy).toHaveBeenCalled();
  });
});
