import { describe, it, expect } from 'vitest';
import {
  createClient,
  CancelToken,
  raceCancelTokens,
  internHeaders,
  getStringCacheStats,
  clearStringCache,
  MemoryCookieJar,
  once,
  parallel
} from '../index';

describe('compose helpers (review 2026-12)', () => {
  it('once() keeps two anonymous middleware apart', async () => {
    const seen: string[] = [];
    const a = once(async (_c, n) => {
      seen.push('a');
      await n();
    });
    const b = once(async (_c, n) => {
      seen.push('b');
      await n();
    });
    const client = createClient({ plugins: [a, b], transport: async () => new Response('x') });
    await client.get('https://e.com');
    expect(seen).toEqual(['a', 'b']);
  });

  it('parallel() runs side-effect middleware and sends the request once', async () => {
    let fetches = 0;
    const seen: string[] = [];
    const client = createClient({
      plugins: [
        parallel(
          async (_c, n) => {
            seen.push('x');
            await n();
          },
          async () => {
            seen.push('y');
          }
        )
      ],
      transport: async () => {
        fetches++;
        return new Response('ok');
      }
    });
    const res = await client.text('https://e.com');
    expect(res.data).toBe('ok');
    expect(fetches).toBe(1);
    expect(seen.sort()).toEqual(['x', 'y']);
  });
});

describe('CancelToken races (review 2026-12)', () => {
  it('does not leave subscriptions on later tokens when an earlier one is already cancelled', () => {
    const a = CancelToken.source();
    a.cancel('x');
    const longLived = CancelToken.source();
    const raced = CancelToken.race([{ cancelToken: a.token }, { cancelToken: longLived.token }]);
    expect(raced.reason?.message).toBe('x');
    expect((longLived.token as any)._listeners.size).toBe(0);

    const raced2 = raceCancelTokens(a.token, longLived.token);
    expect(raced2.reason?.message).toBe('x');
    expect((longLived.token as any)._listeners.size).toBe(0);
  });
});

describe('internHeaders (review 2026-12)', () => {
  it('never keeps header values (credentials) in the global string cache', () => {
    clearStringCache();
    const out = internHeaders(new Headers({ Authorization: 'Bearer secret-user-1' }));
    expect(out.get('authorization')).toBe('Bearer secret-user-1');
    expect(getStringCacheStats().size).toBe(1);
  });
});

describe('MemoryCookieJar RFC 6265 behaviour (review 2026-12)', () => {
  it('sends values back exactly as received (base64 / JWT)', async () => {
    const jar = new MemoryCookieJar();
    await jar.set('https://e.com/', 'sid=abc+/def==; Path=/');
    expect(await jar.get('https://e.com/')).toBe('sid=abc+/def==');
  });

  it('sends Domain cookies to the domain and its subdomains, host-only cookies to the host only', async () => {
    const jar = new MemoryCookieJar();
    await jar.set('https://login.example.com/', 'sso=1; Domain=example.com; Path=/');
    await jar.set('https://login.example.com/', 'local=1; Path=/');
    expect(await jar.get('https://app.example.com/')).toBe('sso=1');
    expect(await jar.get('https://example.com/')).toBe('sso=1');
    expect((await jar.get('https://login.example.com/')).split('; ').sort()).toEqual(['local=1', 'sso=1']);
    expect(await jar.get('https://evil-example.com/')).toBe('');
  });

  it('Max-Age wins over a past Expires', async () => {
    const jar = new MemoryCookieJar();
    await jar.set('https://e.com/', 'a=1; Max-Age=3600; Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    expect(await jar.get('https://e.com/')).toBe('a=1');
  });

  it('keeps same-name cookies on different paths and orders the most specific first', async () => {
    const jar = new MemoryCookieJar();
    await jar.set('https://e.com/', 'pref=root; Path=/');
    await jar.set('https://e.com/admin', 'pref=admin; Path=/admin');
    expect(await jar.get('https://e.com/')).toBe('pref=root');
    expect(await jar.get('https://e.com/admin/users')).toBe('pref=admin; pref=root');
  });

  it('enforces Secure, __Secure- and __Host- rules', async () => {
    const jar = new MemoryCookieJar();
    await jar.set('http://a.example.com/', 'plain=1; Secure; Path=/');
    await jar.set('http://a.example.com/', '__Secure-x=evil; Secure; Path=/');
    await jar.set('https://a.example.com/', '__Host-id=evil; Secure; Domain=example.com; Path=/');
    await jar.set('https://a.example.com/', '__Host-ok=1; Secure; Path=/');
    expect(await jar.get('https://a.example.com/')).toBe('__Host-ok=1');
  });

  it('uses the RFC default-path when Path is missing and deletes across paths', async () => {
    const jar = new MemoryCookieJar();
    await jar.set('https://e.com/docs/page', 'd=1');
    expect(await jar.get('https://e.com/docs/other')).toBe('d=1');
    expect(await jar.get('https://e.com/')).toBe('');
    await jar.delete('https://e.com/docs/x', 'd');
    expect(await jar.get('https://e.com/docs/other')).toBe('');
  });
});
