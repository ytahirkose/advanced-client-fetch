import { describe, it, expect } from 'vitest';
import { createAxiosAdapter } from '../index';

const echo = (seen: Request[]) => async (req: Request) => {
  seen.push(req);
  return new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } });
};

describe('axios adapter (second review pass)', () => {
  it('B9: instances created from one config object never share header objects', async () => {
    const base = { baseURL: 'https://api.test', headers: { common: { Accept: 'application/json' } } };
    const seenA: Request[] = [];
    const seenB: Request[] = [];
    const userA = createAxiosAdapter({ ...base, transport: echo(seenA) });
    const userB = createAxiosAdapter({ ...base, transport: echo(seenB) });
    (userA.defaults.headers as any).common.Authorization = 'Bearer USER_A';
    await userB.get('/me');
    expect(seenB[0].headers.get('authorization')).toBeNull();
    expect(base.headers.common).toEqual({ Accept: 'application/json' });
    await userA.get('/me');
    expect(seenA[0].headers.get('authorization')).toBe('Bearer USER_A');
  });

  it('B42: defaults.headers.common and method groups exist', async () => {
    const seen: Request[] = [];
    const api = createAxiosAdapter({ baseURL: 'https://api.test', transport: echo(seen) });
    (api.defaults.headers as any).common.Authorization = 'Bearer T';
    (api.defaults.headers as any).post['X-Post'] = '1';
    await api.post('/x', { a: 1 });
    expect(seen[0].headers.get('authorization')).toBe('Bearer T');
    expect(seen[0].headers.get('x-post')).toBe('1');
  });

  it('B10: allowAbsoluteUrls: false rejects dot segments that climb out of baseURL', async () => {
    const seen: Request[] = [];
    const api = createAxiosAdapter({
      baseURL: 'https://api.test/v1/tenant/42',
      allowAbsoluteUrls: false,
      transport: echo(seen)
    });
    for (const path of ['../../admin', '%2e%2e/%2e%2e/admin', '.%2E/.%2e/other']) {
      await expect(api.get(path)).rejects.toMatchObject({ code: 'ERR_INVALID_URL' });
    }
    await api.get('users/7?x=1');
    expect(seen[0].url).toBe('https://api.test/v1/tenant/42/users/7?x=1');
    expect(seen).toHaveLength(1);
  });
});
