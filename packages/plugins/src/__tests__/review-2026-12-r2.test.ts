import { describe, it, expect } from 'vitest';
import { createClient, isAbortError } from '@advanced-client-fetch/core';
import { dedupe, retry, cache } from '../index';

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers as Record<string, string>) }
  });

/** Transport that resolves after `ms` unless the request signal aborts first */
const slow = (ms: number, onAbort?: () => void) => (req: Request) =>
  new Promise<Response>((resolve, reject) => {
    const t = setTimeout(() => resolve(json({ ok: true })), ms);
    req.signal.addEventListener('abort', () => {
      clearTimeout(t);
      onAbort?.();
      reject(req.signal.reason ?? new DOMException('aborted', 'AbortError'));
    });
  });

const withTimeout = <T>(p: Promise<T>, ms = 1000) =>
  Promise.race([p, new Promise<'HANG'>((r) => setTimeout(() => r('HANG'), ms))]);

describe('dedupe (second review pass)', () => {
  it('retry() outside dedupe() does not hang on a retryable status (preset order)', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [retry({ retries: 2, minDelay: 1, maxDelay: 2 }), dedupe()],
      transport: async () => (++calls < 2 ? new Response('busy', { status: 503 }) : json({ v: 1 }))
    });
    const res = await withTimeout(client.get('https://api.test/r'));
    expect(res).not.toBe('HANG');
    expect((res as any).data).toEqual({ v: 1 });
    expect(calls).toBe(2);
  });

  it("one caller's abort rejects only that caller; others still get the response", async () => {
    let transportAborted = false;
    const client = createClient({ plugins: [dedupe()], transport: slow(40, () => (transportAborted = true)) });
    const leader = new AbortController();
    const a = client.get('https://api.test/x', { signal: leader.signal });
    const b = client.get('https://api.test/x');
    setTimeout(() => leader.abort(), 5);
    const [ra, rb] = await Promise.allSettled([a, b]);
    expect(ra.status).toBe('rejected');
    expect(isAbortError((ra as PromiseRejectedResult).reason)).toBe(true);
    expect(rb.status).toBe('fulfilled');
    expect((rb as PromiseFulfilledResult<any>).value.data).toEqual({ ok: true });
    expect(transportAborted).toBe(false);
  });

  it("a short timeout on the leader does not fail a follower without timeout", async () => {
    const client = createClient({ plugins: [dedupe()], transport: slow(40) });
    const a = client.get('https://api.test/t', { timeout: 10 });
    const b = client.get('https://api.test/t');
    const [ra, rb] = await Promise.allSettled([a, b]);
    expect(ra.status).toBe('rejected');
    expect(rb.status).toBe('fulfilled');
  });

  it('an aborted follower rejects promptly and the leader is unaffected', async () => {
    const client = createClient({ plugins: [dedupe()], transport: slow(80) });
    const a = client.get('https://api.test/f');
    const follower = new AbortController();
    const b = client.get('https://api.test/f', { signal: follower.signal });
    const started = Date.now();
    setTimeout(() => follower.abort(), 5);
    await expect(b).rejects.toSatisfy(isAbortError);
    expect(Date.now() - started).toBeLessThan(60);
    await expect(a).resolves.toMatchObject({ data: { ok: true } });
  });

  it('the shared request is aborted once every caller aborted', async () => {
    let transportAborted = false;
    const client = createClient({ plugins: [dedupe()], transport: slow(100, () => (transportAborted = true)) });
    const c1 = new AbortController();
    const c2 = new AbortController();
    const p = Promise.allSettled([
      client.get('https://api.test/all', { signal: c1.signal }),
      client.get('https://api.test/all', { signal: c2.signal })
    ]);
    setTimeout(() => {
      c1.abort();
      c2.abort();
    }, 5);
    const results = await p;
    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    await new Promise((r) => setTimeout(r, 5));
    expect(transportAborted).toBe(true);
  });

  it('a single caller gets the original response (no unread tee branch) and SSE is never shared', async () => {
    let seen: Response | undefined;
    const client = createClient({
      plugins: [dedupe()],
      transport: async () => {
        seen = json({ a: 1 });
        return seen;
      }
    });
    const res = await client.get('https://api.test/one', { responseType: 'document' });
    expect(res.data).toBe(seen);

    let calls = 0;
    const sse = createClient({
      plugins: [dedupe()],
      transport: async () => {
        calls++;
        return new Response('data: x\n\n', { headers: { 'content-type': 'text/event-stream' } });
      }
    });
    const read = async () => {
      const out: string[] = [];
      for await (const ev of sse.sse('https://api.test/sse')) out.push(ev.data);
      return out;
    };
    const [x, y] = await Promise.all([read(), read()]);
    expect(x).toEqual(['x']);
    expect(y).toEqual(['x']);
    expect(calls).toBe(2);
  });

  it('cache + retry + dedupe preset-like stack still works', async () => {
    let calls = 0;
    const client = createClient({
      plugins: [retry({ retries: 1, minDelay: 1, maxDelay: 1 }), cache(), dedupe()],
      transport: async () => (++calls === 1 ? new Response('x', { status: 503 }) : json({ v: calls }))
    });
    const res = await withTimeout(client.get('https://api.test/c'));
    expect((res as any).data).toEqual({ v: 2 });
  });
});

import { timeout as timeoutPlugin } from '../index';

describe('stream abort with timeout plugins (second review pass)', () => {
  const endless = (state: { aborted: boolean }) => async (req: Request) => {
    req.signal.addEventListener('abort', () => (state.aborted = true));
    return new Response(
      new ReadableStream<Uint8Array>({
        async pull(c) {
          await new Promise((r) => setTimeout(r, 5));
          if (req.signal.aborted) {
            c.error(req.signal.reason);
            return;
          }
          c.enqueue(new Uint8Array([1]));
        }
      })
    );
  };

  for (const [label, plugin] of [
    ['timeout()', () => timeoutPlugin({ timeout: 5000 })],
    ['retry({ timeoutPerAttempt })', () => retry({ timeoutPerAttempt: 5000 })],
    ['retry({ totalTimeout })', () => retry({ totalTimeout: 5000 })]
  ] as const) {
    it(`B6: aborting after the headers still cancels the download with ${label}`, async () => {
      const state = { aborted: false };
      const client = createClient({ plugins: [plugin()], transport: endless(state) });
      const ac = new AbortController();
      const res = await client.get('https://api.test/s', { responseType: 'stream', signal: ac.signal });
      const reader = (res.data as ReadableStream<Uint8Array>).getReader();
      await reader.read();
      ac.abort();
      await expect(
        (async () => {
          for (;;) {
            const { done } = await reader.read();
            if (done) return 'done';
          }
        })()
      ).rejects.toBeDefined();
      expect(state.aborted).toBe(true);
    });
  }
});
