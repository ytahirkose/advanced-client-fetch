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

describe('axios adapter (second review pass): B42 rest', () => {
  it('CancelToken works as a constructor and via source()', async () => {
    const axios = createAxiosAdapter({
      transport: (req: Request) =>
        new Promise<Response>((_resolve, reject) => {
          if (req.signal.aborted) return reject(req.signal.reason);
          req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true });
        })
    } as any);
    let cancel!: (m?: string) => void;
    const token = new axios.CancelToken((c: any) => (cancel = c));
    const pending = axios.get('https://api.test/a', { cancelToken: token });
    cancel('stop');
    const err = await pending.catch((e: any) => e);
    expect(axios.isCancel(err)).toBe(true);
    expect(token.reason).toEqual({ message: 'stop' });
    expect(() => token.throwIfRequested()).toThrow('stop');

    const source = axios.CancelToken.source();
    const p2 = axios.get('https://api.test/b', { cancelToken: source.token });
    source.cancel();
    expect(axios.isCancel(await p2.catch((e: any) => e))).toBe(true);
  });

  it('create() inherits defaults changed after creation', async () => {
    const seen: Record<string, string | null>[] = [];
    const axios = createAxiosAdapter({
      transport: async (req: Request) => {
        seen.push({ url: req.url, auth: req.headers.get('x-token') });
        return new Response('{}', { headers: { 'content-type': 'application/json' } });
      }
    } as any);
    axios.defaults.baseURL = 'https://api.test/v2';
    axios.defaults.headers.common['X-Token'] = 't1';
    const child = axios.create({ timeout: 1000 });
    await child.get('/users');
    expect(seen[0]).toEqual({ url: 'https://api.test/v2/users', auth: 't1' });
  });

  it('response headers have case-insensitive get()/has() without changing keys', async () => {
    const axios = createAxiosAdapter({
      transport: async () => new Response('{}', { headers: { 'content-type': 'application/json', 'X-Request-Id': 'r1' } })
    } as any);
    const res = await axios.get('https://api.test/h');
    expect((res.headers as any).get('X-REQUEST-ID')).toBe('r1');
    expect((res.headers as any).has('content-type')).toBe(true);
    expect(Object.keys(res.headers)).not.toContain('get');
    expect(JSON.parse(JSON.stringify(res.headers))['x-request-id']).toBe('r1');
  });
});

describe('independent review fixes: adapter URL containment (L1)', () => {
  it('rejects encoded separators inside dot segments with allowAbsoluteUrls: false', async () => {
    const axios = createAxiosAdapter({
      baseURL: 'https://api.example.com/v1',
      allowAbsoluteUrls: false,
      transport: async () => new Response('{}', { headers: { 'content-type': 'application/json' } })
    } as any);
    for (const path of ['..%2fadmin', '%2E%2E%2Fadmin', '..%5cadmin']) {
      await expect(axios.get(path)).rejects.toMatchObject({ code: 'ERR_INVALID_URL' });
    }
    await expect(axios.get('projects/group%2Fproject')).resolves.toMatchObject({ status: 200 });
  });
});

describe('second review fixes: adapter dot-segment disguises (L4) and //host (L2)', () => {
  it('rejects ..; and overlong forms; //host stays a path below baseURL', async () => {
    const seen: string[] = [];
    const axios = createAxiosAdapter({
      baseURL: 'https://api.example.com/v1',
      allowAbsoluteUrls: false,
      transport: async (req: Request) => {
        seen.push(req.url);
        return new Response('{}', { headers: { 'content-type': 'application/json' } });
      }
    } as any);
    for (const path of ['..;/admin', '%c0%ae%c0%ae/admin', 'x/%2e%2e%u002fadmin']) {
      await expect(axios.get(path)).rejects.toMatchObject({ code: 'ERR_INVALID_URL' });
    }
    await axios.get('//users');
    expect(seen).toEqual(['https://api.example.com/v1/users']);
  });
});
