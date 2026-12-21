import { describe, it, expect, vi, afterEach } from 'vitest';
import { createClient, generateRequestId } from '../index';

describe('second review pass (2026-12-22): runtime', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('B1: works without a global `crypto` (Node 18)', async () => {
    vi.stubGlobal('crypto', undefined);
    expect(generateRequestId()).toMatch(/^req_/);
    const client = createClient({
      transport: async () => new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } })
    });
    const res = await client.get('https://api.test/x');
    expect(res.data).toEqual({ ok: true });
  });
});

import { stripHtmlToText } from '../index';

describe('second review pass (2026-12-22): fetch tool', () => {
  it('B2: stripHtmlToText stays linear with many raw-text tags', () => {
    const html = '<script></script>'.repeat(Math.ceil((2 * 1024 * 1024) / 17));
    const started = performance.now();
    expect(stripHtmlToText(html)).toBe('');
    expect(performance.now() - started).toBeLessThan(1500);
    expect(stripHtmlToText('a<SCRIPT>x</ScRiPt >b<style>y</style/x>c')).toBe('a b c');
  });

  it('B23: unquoted apostrophes, closing tags with a slash, invalid code points', () => {
    expect(stripHtmlToText("<img alt=Don't src=x.png> Important <p>Second para</p>")).toBe(
      'Important\nSecond para'
    );
    expect(stripHtmlToText('<script>a</script/x>c')).toBe('c');
    expect(stripHtmlToText('a&#0;b&#55296;c')).toBe('a\ufffdb\ufffdc');
    expect(stripHtmlToText('<a href="x>y">link</a>')).toBe('link');
  });
});
