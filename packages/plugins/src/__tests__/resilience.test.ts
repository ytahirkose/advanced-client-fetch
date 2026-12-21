import { describe, it, expect, vi, afterEach } from 'vitest';
import { createClient } from '@advanced-client-fetch/core';
import {
  circuitBreaker,
  cacheWithSWR,
  rateLimit,
  MemoryCacheStorage,
  type CircuitBreakerEntry
} from '../index';

describe('@advanced-client-fetch/plugins resilience & SWR', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('circuitBreaker', () => {
    it('persists failures below threshold, opens at failureThreshold > 1, and isolates instances', async () => {
      const states: Array<{ key: string; state: string }> = [];
      let shouldFail = true;

      const transport1 = vi.fn(async () => {
        if (shouldFail) throw new Error('boom');
        return new Response('ok', { status: 200 });
      });

      const client1 = createClient({
        baseURL: 'https://api.example.com',
        plugins: [
          circuitBreaker({
            failureThreshold: 3,
            window: 5000,
            resetTimeout: 1000,
            onStateChange: (key, state) => states.push({ key, state })
          })
        ],
        transport: transport1
      });

      // Independent circuitBreaker instance must NOT share state
      const transport2 = vi.fn(async () => new Response('ok', { status: 200 }));
      const client2 = createClient({
        baseURL: 'https://api.example.com',
        plugins: [
          circuitBreaker({
            failureThreshold: 3,
            window: 5000,
            resetTimeout: 1000
          })
        ],
        transport: transport2
      });

      await expect(client1.get('/flaky')).rejects.toThrow('boom');
      await expect(client1.get('/flaky')).rejects.toThrow('boom');
      expect(states).toHaveLength(0);

      await expect(client1.get('/flaky')).rejects.toThrow('boom');
      expect(states).toEqual([{ key: 'https://api.example.com', state: 'open' }]);

      // Circuit is now open: fail fast without calling transport1
      await expect(client1.get('/flaky')).rejects.toThrow('Circuit breaker is open');
      expect(transport1).toHaveBeenCalledTimes(3);

      // client2 remains unaffected for the exact same URL
      const res2 = await client2.get('/flaky');
      expect(res2.status).toBe(200);
      expect(transport2).toHaveBeenCalledTimes(1);
    });

    it('counts HTTP 5xx (and custom isFailure) responses toward failures and returns 5xx normally', async () => {
      const states: string[] = [];
      const transport = vi.fn(async () => new Response('err', { status: 503 }));

      const client = createClient({
        baseURL: 'https://api.example.com',
        validateStatus: () => true,
        plugins: [
          circuitBreaker({
            failureThreshold: 2,
            window: 5000,
            resetTimeout: 1000,
            onStateChange: (_k, s) => states.push(s)
          })
        ],
        transport
      });

      const r1 = await client.get('/svc');
      const r2 = await client.get('/svc');
      expect(r1.status).toBe(503);
      expect(r2.status).toBe(503);
      expect(states).toEqual(['open']);

      await expect(client.get('/svc')).rejects.toThrow('Circuit breaker is open');
      expect(transport).toHaveBeenCalledTimes(2);

      // Custom isFailure predicate (e.g. 429)
      const states429: string[] = [];
      const client429 = createClient({
        baseURL: 'https://api.example.com',
        validateStatus: () => true,
        plugins: [
          circuitBreaker({
            failureThreshold: 2,
            window: 5000,
            resetTimeout: 1000,
            isFailure: (res) => res.status === 429 || res.status >= 500,
            onStateChange: (_k, s) => states429.push(s)
          })
        ],
        transport: async () => new Response('rate', { status: 429 })
      });
      await client429.get('/rl');
      await client429.get('/rl');
      expect(states429).toEqual(['open']);
    });

    it('uses real sliding window so expired failures do not trip the circuit', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

      const states: string[] = [];
      const client = createClient({
        baseURL: 'https://api.example.com',
        plugins: [
          circuitBreaker({
            failureThreshold: 3,
            window: 1000,
            resetTimeout: 2000,
            onStateChange: (_k, s) => states.push(s)
          })
        ],
        transport: async () => {
          throw new Error('fail');
        }
      });

      await expect(client.get('/win')).rejects.toThrow('fail');
      await expect(client.get('/win')).rejects.toThrow('fail');
      vi.advanceTimersByTime(1001); // First two failures fall outside 1000ms window
      await expect(client.get('/win')).rejects.toThrow('fail');
      await expect(client.get('/win')).rejects.toThrow('fail');
      expect(states).toEqual([]); // Only 2 failures inside current window

      await expect(client.get('/win')).rejects.toThrow('fail');
      expect(states).toEqual(['open']);
    });

    it('handles half-open transitions: re-opens on failure and closes on success', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

      const states: string[] = [];
      const storage = new Map<string, CircuitBreakerEntry>();
      let mode: 'throw' | '500' | 'ok' = 'throw';

      const client = createClient({
        baseURL: 'https://api.example.com',
        validateStatus: () => true,
        plugins: [
          circuitBreaker({
            failureThreshold: 1,
            window: 5000,
            resetTimeout: 1000,
            storage,
            onStateChange: (_k, s) => states.push(s)
          })
        ],
        transport: async () => {
          if (mode === 'throw') throw new Error('down');
          if (mode === '500') return new Response('err', { status: 500 });
          return new Response('ok', { status: 200 });
        }
      });

      // Trip open
      await expect(client.get('/probe')).rejects.toThrow('down');
      expect(states).toEqual(['open']);

      // Advance past resetTimeout -> half-open probe fails with 500 -> immediately re-opens
      vi.advanceTimersByTime(1001);
      mode = '500';
      const probe500 = await client.get('/probe');
      expect(probe500.status).toBe(500);
      expect(states).toEqual(['open', 'half-open', 'open']);

      // Fails fast again before next resetTimeout
      await expect(client.get('/probe')).rejects.toThrow('Circuit breaker is open');

      // Advance past resetTimeout -> half-open probe succeeds -> closes & clears failureTimestamps
      vi.advanceTimersByTime(1001);
      mode = 'ok';
      const probeOk = await client.get('/probe');
      expect(probeOk.status).toBe(200);
      expect(states).toEqual(['open', 'half-open', 'open', 'half-open', 'closed']);
      // Closed again and healthy: the circuit entry is dropped (bounded storage, since 1.8.0)
      expect(storage.has('https://api.example.com')).toBe(false);
    });

    it('limits concurrent probes in half-open state via halfOpenMaxAttempts', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

      let fail = true;
      let releaseProbe!: () => void;
      const client = createClient({
        baseURL: 'https://api.example.com',
        plugins: [
          circuitBreaker({
            failureThreshold: 1,
            window: 5000,
            resetTimeout: 500,
            halfOpenMaxAttempts: 1
          })
        ],
        transport: async () => {
          if (fail) throw new Error('err');
          await new Promise<void>((r) => {
            releaseProbe = r;
          });
          return new Response('ok', { status: 200 });
        }
      });

      await expect(client.get('/ho')).rejects.toThrow('err');
      vi.advanceTimersByTime(501);
      fail = false;

      const probe1 = client.get('/ho');
      await expect(client.get('/ho')).rejects.toThrow('Circuit breaker is open');
      releaseProbe();
      await expect(probe1).resolves.toMatchObject({ status: 200 });
    });
  });

  describe('cacheWithSWR', () => {
    it('serves fresh, stale-while-revalidating (deduplicated), and expires after ttl + staleTtl', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

      const storage = new MemoryCacheStorage();
      let originCalls = 0;
      let revalidateCalls = 0;
      let resolveRevalidate!: (res: Response) => void;

      const revalidate = vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            revalidateCalls++;
            resolveRevalidate = resolve;
          })
      );

      const client = createClient({
        baseURL: 'https://api.example.com',
        plugins: [
          cacheWithSWR({
            storage,
            ttl: 1000,
            staleTtl: 2000,
            revalidate
          })
        ],
        transport: async () => {
          originCalls++;
          return new Response(JSON.stringify({ version: originCalls }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
      });

      // 1. Initial miss
      const r1 = await client.get<any>('/feed');
      expect(r1.data).toEqual({ version: 1 });
      expect(r1.meta.cacheHit).toBe(false);
      expect(originCalls).toBe(1);

      // 2. Fresh hit (age = 500 < ttl 1000)
      vi.advanceTimersByTime(500);
      const r2 = await client.get<any>('/feed');
      expect(r2.data).toEqual({ version: 1 });
      expect(r2.meta.cacheHit).toBe(true);
      expect(r2.meta.staleWhileRevalidate).toBeUndefined();
      expect(revalidateCalls).toBe(0);

      // 3. Stale window (age = 1500 >= ttl 1000 and < ttl + staleTtl 3000)
      vi.advanceTimersByTime(1000);
      const [s1, s2] = await Promise.all([client.get<any>('/feed'), client.get<any>('/feed')]);
      expect(s1.data).toEqual({ version: 1 });
      expect(s1.meta.staleWhileRevalidate).toBe(true);
      expect(s2.data).toEqual({ version: 1 });
      expect(s2.meta.staleWhileRevalidate).toBe(true);
      // Concurrent background revalidations are deduplicated
      expect(revalidateCalls).toBe(1);

      // Finish background revalidation
      resolveRevalidate(
        new Response(JSON.stringify({ version: 2 }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      );
      await vi.advanceTimersByTimeAsync(0);

      // Next request gets fresh revalidated response
      const r3 = await client.get<any>('/feed');
      expect(r3.data).toEqual({ version: 2 });
      expect(r3.meta.cacheHit).toBe(true);
      expect(r3.meta.staleWhileRevalidate).toBeUndefined();

      // 4. Past ttl + staleTtl (age >= 3000): hard miss, hits origin again
      vi.advanceTimersByTime(3001);
      const r4 = await client.get<any>('/feed');
      expect(r4.data).toEqual({ version: 2 });
      expect(r4.meta.cacheHit).toBe(false);
      expect(originCalls).toBe(2);

      storage.destroy();
    });
  });

  describe('rateLimit', () => {
    it('isolates per-middleware storage and prunes expired entries above maxEntries', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

      const onLimitReached = vi.fn();
      const clientA = createClient({
        baseURL: 'https://api.example.com',
        plugins: [rateLimit({ requests: 2, window: 1000, onLimitReached })],
        transport: async () => new Response('ok')
      });
      const clientB = createClient({
        baseURL: 'https://api.example.com',
        plugins: [rateLimit({ requests: 2, window: 1000 })],
        transport: async () => new Response('ok')
      });

      await clientA.get('/items');
      await clientA.get('/items');
      await expect(clientA.get('/items')).rejects.toThrow(/Rate limit exceeded/);
      expect(onLimitReached).toHaveBeenCalledWith('https://api.example.com', 2); // default key: origin (1.9.0)

      // Independent middleware instance is NOT affected
      await expect(clientB.get('/items')).resolves.toMatchObject({ status: 200 });

      // Test opportunistic pruning with small maxEntries
      const clientPrune = createClient({
        baseURL: 'https://api.example.com',
        // per-URL keys (the pre-1.9.0 default) to exercise pruning across several keys
        plugins: [rateLimit({ requests: 1, window: 500, maxEntries: 2, keyGenerator: (req) => req.url })],
        transport: async () => new Response('ok')
      });

      await clientPrune.get('/k1');
      await clientPrune.get('/k2');
      await clientPrune.get('/k3');
      vi.advanceTimersByTime(600);
      await expect(clientPrune.get('/k1')).resolves.toMatchObject({ status: 200 });
    });
  });
});
