// Minimal subset of the `undici` typings used by the examples (install `undici` for the real ones).
export interface AgentOptions {
  connect?: { lookup?: (...args: any[]) => void; [key: string]: unknown };
  [key: string]: unknown;
}
export declare class Agent {
  constructor(options?: AgentOptions);
}
export declare class ProxyAgent {
  constructor(uri: string);
}
