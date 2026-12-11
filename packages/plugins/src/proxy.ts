/**
 * Proxy configuration plugin (informational only — see `proxy()` docs)
 */

import type { Middleware, Context, ProxyConfig } from '@advanced-client-fetch/core';

export interface ProxyPluginOptions {
  /** Default proxy configuration */
  proxy?: ProxyConfig;
  /** Proxy bypass list (URLs that should not use proxy) */
  bypass?: string[];
  /** Custom proxy resolver */
  proxyResolver?: (url: string) => ProxyConfig | null;
}

/**
 * Proxy "support" middleware.
 *
 * @deprecated This plugin does NOT route traffic through a proxy. It only resolves the proxy
 * configuration (honouring `bypass`) and stores it on `ctx.state.proxy` for later middleware.
 * Fetch has no portable proxy option: to actually use a proxy, pass a custom `transport`
 * (e.g. Node/undici `fetch(req, { dispatcher: new ProxyAgent(url) })`).
 */
export function proxy(options: ProxyPluginOptions = {}): Middleware {
  const { proxy: defaultProxy, bypass = [], proxyResolver } = options;

  return async (ctx: Context, next: () => Promise<void>): Promise<void> => {
    if (typeof window !== 'undefined') {
      return next();
    }

    const req = ctx.req;
    const proxyConfig =
      (ctx.meta?.proxy as ProxyConfig | undefined) ??
      proxyResolver?.(req.url) ??
      defaultProxy ??
      null;

    if (proxyConfig) {
      const url = new URL(req.url);
      const shouldBypass = bypass.some((pattern: string) => {
        if (pattern.startsWith('*.')) {
          const domain = pattern.slice(2);
          return url.hostname.endsWith(domain);
        }
        return url.hostname === pattern || url.hostname.endsWith('.' + pattern);
      });

      if (!shouldBypass) {
        ctx.state.proxy = proxyConfig;
      }
    }

    await next();
  };
}

export default proxy;
