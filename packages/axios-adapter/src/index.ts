/**
 * Axios adapter for Advanced Client Fetch
 * Provides an Axios-compatible interface on top of the fetch-based core client.
 */

export {
  type AxiosAdapterInstance,
  type AxiosAdapterOptions,
  createAxiosAdapter,
  createAxiosAdapter as createAdapter,
  createAxiosAdapter as createAxiosInstance,
  VERSION
} from "./adapter";
export { AXIOS_ERROR_CODES } from "./errors";
export type {
  AxiosError,
  AxiosInstance,
  AxiosInterceptorOptions,
  AxiosRequestConfig,
  AxiosRequestTransformer,
  AxiosResponse,
  AxiosResponseTransformer
} from "./types";
