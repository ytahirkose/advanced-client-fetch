// All-in-one entry point for advanced-client-fetch
// Includes: core + plugins + presets (axios-adapter excluded)

// Core
export * from "./core/index";
export type { Client, ClientOptions, Context, Middleware } from "./core/types";
// Explicitly resolve type re-export ambiguities between core and plugins/presets
export type {
  CachePluginOptions,
  CircuitBreakerPluginOptions,
  DedupePluginOptions,
  ProgressEvent,
  RateLimitPluginOptions,
  RetryPluginOptions
} from "./plugins/index";
// Plugins
export * from "./plugins/index";
// Presets
export * from "./presets/index";
