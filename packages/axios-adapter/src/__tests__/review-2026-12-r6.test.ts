import { describe, it, expect } from 'vitest';
import { createAxiosAdapter } from '../index';

const make = (options: any = {}) =>
  createAxiosAdapter({
    transport: async (r: Request) =>
      new Response(
        JSON.stringify({ url: r.url, auth: r.headers.get('authorization'), type: r.headers.get('content-type'), body: await r.text() })
      ),
    ...options
  });
const U = 'https://api.test/';

// Expected values are what axios 1.23 sends
describe('axios parity', () => {
  it.each([null, false, undefined])('header %s removes a default header', async (value) => {
    for (const headers of [{ Authorization: 'S' }, { common: { Authorization: 'S' } }, { get: { Authorization: 'S' } }]) {
      const api = make({ headers });
      expect((await api.get(U)).data.auth).toBe('S');
      expect((await api.get(U, { headers: { authorization: value } as any })).data.auth).toBeNull();
      expect((await api.create({ headers: { Authorization: value } as any }).get(U)).data.auth).toBeNull();
      expect((await api.get(U)).data.auth).toBe('S');
    }
  });

  it('undefined options keep the defaults', async () => {
    const api = make({ baseURL: `${U}v1`, allowAbsoluteUrls: false, auth: { username: 'u', password: 'p' }, maxContentLength: 1 });
    const unset = { allowAbsoluteUrls: undefined, auth: undefined, baseURL: undefined };
    for (const [client, config] of [[api, unset], [api.create(unset), {}]] as const) {
      const res = await client.get('https://evil.test/x', { ...config, maxContentLength: 9999 });
      expect(res.data.url).toBe(`${U}v1/https://evil.test/x`);
      expect(res.data.auth).toBe('Basic dTpw');
    }
    await expect(api.get('x', { maxContentLength: undefined })).rejects.toThrow();
    const strict = make({ transport: async () => new Response('', { status: 500 }) });
    expect((await strict.get(U, { validateStatus: undefined })).status).toBe(500);
  });

  it('params: null drops the default params', async () => {
    expect((await make({ params: { a: 1 } }).get(U, { params: null as any })).data.url).toBe(U);
  });

  it('encodes objects as a form when the content type says so', async () => {
    const send = async (data: any, type = 'application/x-www-form-urlencoded') =>
      (await make().post(U, data, { headers: { 'content-type': type } })).data;
    const form = async (data: any) => decodeURIComponent((await send(data)).body);
    expect((await send({ a: 1, b: 'x y', c: null })).body).toBe('a=1&b=x+y');
    expect((await send({ a: 1 })).type).toContain('x-www-form-urlencoded');
    expect(await form({ a: [1, 2], b: [{ x: 1 }], c: { d: { e: 1 } }, t: new Date(0) })).toBe(
      'a[]=1&a[]=2&b[0][x]=1&c[d][e]=1&t=1970-01-01T00:00:00.000Z'
    );
    expect((await send('a=1')).body).toBe('a=1');
    expect((await send({ a: 1 }, 'application/json')).body).toBe('{"a":1}');
    const loop: any = {};
    loop.self = loop;
    await expect(send(loop)).rejects.toThrow(/Circular/);
  });
});
