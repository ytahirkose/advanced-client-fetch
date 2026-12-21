import { describe, it, expect, vi } from 'vitest';
import {
  createNodeClient,
  createEdgeClient,
  createAPIServerClient,
  createBrowserClient
} from '../index';

describe('presets (review 2026-12)', () => {
  it('keeps headers passed as a Headers instance', async () => {
    let auth: string | null = null;
    const c = createNodeClient({
      headers: new Headers({ Authorization: 'Bearer t' }) as any,
      cache: false,
      retry: false,
      transport: async (r) => {
        auth = r.headers.get('authorization');
        return new Response('x');
      }
    });
    await c.get('https://e.com');
    expect(auth).toBe('Bearer t');

    let browserAuth: string | null = null;
    const b = createBrowserClient({
      headers: new Headers({ Authorization: 'Bearer b' }) as any,
      transport: async (r) => {
        browserAuth = r.headers.get('authorization');
        return new Response('x');
      }
    } as any);
    await b.get('https://e.com');
    expect(browserAuth).toBe('Bearer b');
  });

  it('createEdgeClient honours a timeout larger than 30 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const c = createEdgeClient({
        timeout: 60000,
        retry: false,
        transport: (r: Request) =>
          new Promise<Response>((resolve, reject) => {
            r.signal.addEventListener('abort', () => reject(r.signal.reason));
            setTimeout(() => resolve(new Response('late but fine')), 45000);
          })
      } as any);
      const settled = c.get('https://e.com').then(
        (res) => res.data,
        (e) => `rejected:${e.message}`
      );
      await vi.advanceTimersByTimeAsync(45001);
      expect(await settled).toBe('late but fine');
    } finally {
      vi.useRealTimers();
    }
  });

  it('createEdgeClient keeps maxRedirects: 0 (redirects are not followed)', async () => {
    let mode: RequestRedirect | undefined;
    const c = createEdgeClient({
      maxRedirects: 0,
      retry: false,
      transport: async (r: Request) => {
        mode = r.redirect;
        return new Response('x');
      }
    } as any);
    await c.get('https://e.com');
    expect(mode).toBe('manual');
  });

  it('specialised presets let caller options override preset defaults', async () => {
    let calls = 0;
    const c = createAPIServerClient({
      cache: false,
      dedupe: false,
      metrics: false,
      transport: async () => {
        calls++;
        return new Response('x');
      }
    });
    await c.get('https://e.com/x');
    await c.get('https://e.com/x');
    expect(calls).toBe(2);
  });
});
