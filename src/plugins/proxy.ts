/**
 * Proxy configuration plugin (informational only — see `proxy()` docs)
 */

import type { Context, Middleware, ProxyConfig } from "../core/index";
import { stripTrailingDots } from "../core/security/address";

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
    if (typeof window !== "undefined") {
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
      const normalizedHost = stripTrailingDots(url.hostname).toLowerCase();
      const shouldBypass = bypass.some((pattern: string) => {
        const normalizedPattern = stripTrailingDots(pattern).toLowerCase();
        if (normalizedPattern.startsWith("*.")) {
          const domain = normalizedPattern.slice(2);
          return domain.length > 0 && normalizedHost.endsWith(`.${domain}`);
        }
        return (
          normalizedHost === normalizedPattern || normalizedHost.endsWith(`.${normalizedPattern}`)
        );
      });

      if (!shouldBypass) {
        ctx.state.proxy = proxyConfig;
      }
    }

    await next();
  };
}

export default proxy;
