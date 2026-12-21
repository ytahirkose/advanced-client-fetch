import { describe, it, expect } from 'vitest';
import { createAxiosAdapter } from '../index';

describe('axios adapter (review 2026-12)', () => {
  const make = (options: Record<string, unknown> = {}) => {
    const seen: Request[] = [];
    const inits: unknown[] = [];
    const api = createAxiosAdapter({
      baseURL: 'https://api.example.com',
      headers: { Authorization: 'Bearer secret' },
      ...options,
      transport: async (req: Request, init?: unknown) => {
        seen.push(req);
        inits.push(init);
        return new Response('{}', { headers: { 'content-type': 'application/json' } });
      }
    } as any);
    return { api, seen, inits };
  };

  it('allowAbsoluteUrls: false keeps absolute and protocol-relative URLs below baseURL', async () => {
    const { api, seen } = make({ allowAbsoluteUrls: false });
    await api.get('https://evil.example.net/x');
    await api.get('//evil.example.net/y');
    expect(seen.map((r) => r.url)).toEqual([
      'https://api.example.com/https://evil.example.net/x',
      'https://api.example.com/evil.example.net/y'
    ]);
    expect(api.getUri({ url: 'https://evil.example.net/z' })).toBe(
      'https://api.example.com/https://evil.example.net/z'
    );
  });

  it('default and per-request allowAbsoluteUrls keep axios semantics', async () => {
    const { api, seen } = make({ allowAbsoluteUrls: false });
    await api.get('https://other.example.com/x', { allowAbsoluteUrls: true });
    const plain = make();
    await plain.api.get('https://other.example.com/y');
    expect(seen[0].url).toBe('https://other.example.com/x');
    expect(plain.seen[0].url).toBe('https://other.example.com/y');
  });

  it('forwards core fetchOptions (e.g. an undici dispatcher) to the transport', async () => {
    const { api, inits } = make({ fetchOptions: { dispatcher: 'agent' } });
    await api.get('/x');
    expect(inits[0]).toEqual({ dispatcher: 'agent' });
  });
});
