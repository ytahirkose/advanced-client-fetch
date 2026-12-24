/**
 * Library version, injected at build time from package.json (see `define` in tsdown.config.ts and vitest.config.ts).
 */
declare const __ACF_VERSION__: string | undefined;

export const VERSION: string =
  typeof __ACF_VERSION__ !== "undefined" && __ACF_VERSION__ ? __ACF_VERSION__ : "0.0.0-dev";

/** Default User-Agent sent by `createDefaultClient` and the server-side presets */
export const DEFAULT_USER_AGENT: string = `advanced-client-fetch/${VERSION}`;
