// All-in-one entry point for advanced-client-fetch
// Includes: core + plugins + presets (axios-adapter excluded)

// Core
export * from '../packages/core/src/index';

// Plugins
export * from '../packages/plugins/src/index';

// Presets
export * from '../packages/presets/src/index';

// Explicitly resolve type re-export ambiguities between core and plugins/presets
export type {
  CachePluginOptions,
  CircuitBreakerPluginOptions,
  DedupePluginOptions,
  ProgressEvent,
  RateLimitPluginOptions,
  RetryPluginOptions
} from '../packages/plugins/src/index';
export type { Client, ClientOptions, Middleware, Context } from '../packages/core/src/types';
