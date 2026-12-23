import { describe, it, expect } from 'vitest';
import { MemoryCookieJar } from '../cookie-manager';
import { parseHttpDate, parseRetryAfter } from '../utils';

describe('round 3: MemoryCookieJar (RFC 6265bis)', () => {
  it('enforces __Secure- / __Host- prefixes case-insensitively', async () => {
    const jar = new MemoryCookieJar();
    await jar.set('http://example.com/', '__host-sid=evil; Domain=example.com; Path=/x');
    await jar.set('http://example.com/', '__SECURE-a=evil');
    await jar.set('https://example.com/', '__HOST-b=evil; Secure; Domain=example.com; Path=/');
    expect(await jar.get('https://example.com/x')).toBe('');
    await jar.set('https://example.com/', '__HoSt-ok=1; Secure; Path=/');
    expect(await jar.get('https://example.com/')).toBe('__HoSt-ok=1');
  });

  it('does not let an insecure origin overwrite or shadow a Secure cookie', async () => {
    const jar = new MemoryCookieJar();
    await jar.set('https://example.com/', 'sid=good; Secure; Path=/');
    await jar.set('http://example.com/', 'sid=evil; Path=/');
    await jar.set('http://example.com/', 'sid=evil2; Path=/app');
    await jar.set('http://sub.example.com/', 'sid=evil3; Domain=example.com; Path=/');
    expect(await jar.get('https://example.com/app')).toBe('sid=good');
    expect(await jar.get('http://example.com/app')).toBe('');
    // an unrelated name or a secure origin still works
    await jar.set('http://example.com/', 'other=1; Path=/');
    await jar.set('https://example.com/', 'sid=new; Secure; Path=/');
    expect(await jar.get('https://example.com/')).toBe('sid=new; other=1');
  });
});

describe('round 3: parseRetryAfter', () => {
  it('accepts delay-seconds and RFC 9110 HTTP-dates only', () => {
    expect(parseRetryAfter('120')).toBe(120000);
    for (const bad of ['+5', '12.', 'abc 1', 'x 2030', 'tomorrow', 'Wed, 21 Oct 2015']) {
      expect(parseRetryAfter(bad)).toBe(1000);
    }
    const future = new Date(Date.now() + 60_000);
    const imf = future.toUTCString();
    expect(parseRetryAfter(imf)).toBeGreaterThan(50_000);
    const [wd, d, mon, y, t] = imf.split(' ');
    const days: Record<string, string> = { 'Sun,': 'Sunday', 'Mon,': 'Monday', 'Tue,': 'Tuesday', 'Wed,': 'Wednesday', 'Thu,': 'Thursday', 'Fri,': 'Friday', 'Sat,': 'Saturday' };
    expect(parseRetryAfter(`${days[wd]}, ${d}-${mon}-${y.slice(2)} ${t} GMT`)).toBeGreaterThan(50_000);
    expect(parseRetryAfter(`${wd.slice(0, 3)} ${mon} ${String(Number(d)).padStart(2, ' ')} ${t} ${y}`)).toBeGreaterThan(50_000);
    expect(parseRetryAfter('Wed, 21 Oct 2015 07:28:00 GMT')).toBe(0);
  });
});

describe('round 3 (review): tolerant but strict HTTP-dates', () => {
  it('accepts lower case, UTC and IMF dates without weekday, like 1.9.0', () => {
    const future = new Date(Date.now() + 60_000).toUTCString(); // "Wed, 23 Dec 2026 05:15:49 GMT"
    for (const value of [future.toLowerCase(), future.replace('GMT', 'UTC'), future.slice(5)]) {
      expect(parseRetryAfter(value), value).toBeGreaterThan(50_000);
      expect(Number.isNaN(parseHttpDate(value)), value).toBe(false);
    }
    for (const bad of ['2030', 'x 2030', '+5', '1', 'Wed, 21 Oct 2099', '']) {
      expect(Number.isNaN(parseHttpDate(bad)), bad).toBe(true);
    }
    expect(parseHttpDate('Sun Nov  6 08:49:37 1994')).toBe(Date.UTC(1994, 10, 6, 8, 49, 37));
    expect(parseHttpDate('Sunday, 06-Nov-94 08:49:37 GMT')).toBe(Date.UTC(1994, 10, 6, 8, 49, 37));
  });
});
