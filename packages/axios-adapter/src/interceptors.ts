import type { AxiosInterceptorManager, AxiosInterceptorOptions, AxiosRequestConfig } from "./types";

interface Interceptor<V> {
  id: number;
  onFulfilled?: (value: V) => any;
  onRejected?: (error: any) => any;
  runWhen?: AxiosInterceptorOptions["runWhen"];
}

export class InterceptorList<V> implements AxiosInterceptorManager<V> {
  private entries: Interceptor<V>[] = [];
  private lastId = 0;

  use(
    onFulfilled?: (value: V) => any,
    onRejected?: (error: any) => any,
    options?: AxiosInterceptorOptions
  ): number {
    const id = ++this.lastId;
    this.entries.push({ id, onFulfilled, onRejected, runWhen: options?.runWhen });
    return id;
  }

  eject(id: number): void {
    this.entries = this.entries.filter((entry) => entry.id !== id);
  }

  clear(): void {
    this.entries = [];
  }

  /** The interceptors for a request, in the order they were added */
  for(config: AxiosRequestConfig): Interceptor<V>[] {
    return this.entries.filter(({ runWhen }) => runWhen?.(config) !== false);
  }
}
