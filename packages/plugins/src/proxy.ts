/**
 * Proxy support plugin for Node.js environments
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
 * Proxy support middleware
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
