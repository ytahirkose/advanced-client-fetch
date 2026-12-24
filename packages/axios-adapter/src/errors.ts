/**
 * Error classes for Advanced Client Fetch Axios compatibility
 */

import type { AxiosError, AxiosRequestConfig, AxiosResponse } from "./types";

/** Error codes used by axios (subset relevant to this adapter) */
export const AXIOS_ERROR_CODES = {
  ERR_NETWORK: "ERR_NETWORK",
  ECONNABORTED: "ECONNABORTED",
  ETIMEDOUT: "ETIMEDOUT",
  ERR_CANCELED: "ERR_CANCELED",
  ERR_BAD_REQUEST: "ERR_BAD_REQUEST",
  ERR_BAD_RESPONSE: "ERR_BAD_RESPONSE",
  ERR_INVALID_URL: "ERR_INVALID_URL"
} as const;

export class BaseAxiosError extends Error implements AxiosError {
  public config: AxiosRequestConfig;
  public code?: string;
  public request?: any;
  public response?: AxiosResponse;
  public isAxiosError = true;
  public status?: number;
  public override cause?: unknown;

  constructor(
    message: string,
    config: AxiosRequestConfig,
    code?: string,
    request?: any,
    response?: AxiosResponse
  ) {
    super(message);
    this.name = "AxiosError";
    this.config = config;
    this.code = code;
    this.request = request;
    this.response = response;
    this.status = response?.status;
  }

  toJSON(): object {
    return {
      message: this.message,
      name: this.name,
      config: this.config,
      code: this.code,
      status: this.status,
      stack: this.stack
    };
  }
}

export class AxiosHttpError extends BaseAxiosError {
  constructor(
    message: string,
    config: AxiosRequestConfig,
    code: string,
    request?: any,
    response?: AxiosResponse
  ) {
    super(message, config, code, request, response);
    this.name = "AxiosHttpError";
  }
}

export class AxiosAbortError extends BaseAxiosError {
  constructor(message: string, config: AxiosRequestConfig, request?: any) {
    super(message, config, AXIOS_ERROR_CODES.ERR_CANCELED, request);
    // axios exposes cancellations as CanceledError
    this.name = "CanceledError";
  }

  /** What `axios.isCancel()` looks at */
  get __CANCEL__(): boolean {
    return true;
  }
}

export class AxiosNetworkError extends BaseAxiosError {
  constructor(message: string, config: AxiosRequestConfig, request?: any) {
    super(message, config, AXIOS_ERROR_CODES.ERR_NETWORK, request);
    this.name = "AxiosNetworkError";
  }
}

export class AxiosTimeoutError extends BaseAxiosError {
  constructor(message: string, config: AxiosRequestConfig, request?: any) {
    super(message, config, AXIOS_ERROR_CODES.ECONNABORTED, request);
    this.name = "AxiosTimeoutError";
  }
}
