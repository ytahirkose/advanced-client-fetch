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
