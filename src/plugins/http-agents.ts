/**
 * HTTP Agents support plugin for Node.js
 */

import type { Context, Middleware } from "../core/index";

export interface HTTPAgentsPluginOptions {
  /** Default HTTP agent */
  httpAgent?: any;
  /** Default HTTPS agent */
  httpsAgent?: any;
  /** Agent factory function */
  agentFactory?: (url: string, options: any) => any;
}

/**
 * HTTP agents "support" middleware.
 *
 * @deprecated This plugin does NOT change how connections are made. It only selects an agent and
 * stores it on `ctx.state.agent` for later middleware; fetch ignores Node `http.Agent`s. Use a
 * custom `transport` (e.g. undici `Agent` via `dispatcher`) for connection pooling / TLS options.
 */
export function httpAgents(options: HTTPAgentsPluginOptions = {}): Middleware {
  const { httpAgent: defaultHttpAgent, httpsAgent: defaultHttpsAgent, agentFactory } = options;

  return async (ctx: Context, next: () => Promise<void>): Promise<void> => {
    if (typeof window === "undefined") {
      const httpAgent = ctx.meta?.httpAgent || defaultHttpAgent;
      const httpsAgent = ctx.meta?.httpsAgent || defaultHttpsAgent;
      const url = new URL(ctx.req.url);
      const isHttps = url.protocol === "https:";

      if (agentFactory) {
        const agent = agentFactory(ctx.req.url, options);
        if (agent) ctx.state.agent = agent;
      } else if (isHttps && httpsAgent) {
        ctx.state.agent = httpsAgent;
      } else if (!isHttps && httpAgent) {
        ctx.state.agent = httpAgent;
      }
    }

    await next();
  };
}

export interface HTTPAgentOptions {
  keepAlive: boolean;
  keepAliveMsecs: number;
  maxSockets: number;
  maxFreeSockets: number;
  timeout: number;
  freeSocketTimeout: number;
}

type TLSMaterial = string | Uint8Array | Array<string | Uint8Array>;

export interface HTTPSAgentOptions extends HTTPAgentOptions {
  rejectUnauthorized: boolean;
  ca: TLSMaterial | undefined;
  cert: TLSMaterial | undefined;
  key: TLSMaterial | undefined;
  passphrase: string | undefined;
  pfx: TLSMaterial | undefined;
}

/**
 * Create a plain HTTP agent *options object* (not an `http.Agent` instance).
 * @deprecated Informational only; see `httpAgents()`.
 */
export function createHTTPAgent(options: Partial<HTTPAgentOptions> = {}): HTTPAgentOptions {
  return {
    keepAlive: options.keepAlive ?? true,
    keepAliveMsecs: options.keepAliveMsecs ?? 1000,
    maxSockets: options.maxSockets ?? Infinity,
    maxFreeSockets: options.maxFreeSockets ?? 256,
    timeout: options.timeout ?? 0,
    freeSocketTimeout: options.freeSocketTimeout ?? 15000
  };
}

/**
 * Create a plain HTTPS agent *options object* (not an `https.Agent` instance).
 * @deprecated Informational only; see `httpAgents()`.
 */
export function createHTTPSAgent(options: Partial<HTTPSAgentOptions> = {}): HTTPSAgentOptions {
  return {
    ...createHTTPAgent(options),
    rejectUnauthorized: options.rejectUnauthorized ?? true,
    ca: options.ca,
    cert: options.cert,
    key: options.key,
    passphrase: options.passphrase,
    pfx: options.pfx
  };
}

export default httpAgents;
