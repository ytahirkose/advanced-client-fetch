/**
 * Error classes for Advanced Client Fetch Axios compatibility
 */

import type { AxiosError, AxiosRequestConfig, AxiosResponse } from './types';

/** Error codes used by axios (subset relevant to this adapter) */
export const AXIOS_ERROR_CODES = {
  ERR_NETWORK: 'ERR_NETWORK',
  ECONNABORTED: 'ECONNABORTED',
  ETIMEDOUT: 'ETIMEDOUT',
  ERR_CANCELED: 'ERR_CANCELED',
  ERR_BAD_REQUEST: 'ERR_BAD_REQUEST',
  ERR_BAD_RESPONSE: 'ERR_BAD_RESPONSE',
  ERR_INVALID_URL: 'ERR_INVALID_URL'
} as const;

export class BaseAxiosError extends Error implements AxiosError {
  public config: AxiosRequestConfig;
  public code?: string;
  public request?: any;
  public response?: AxiosResponse;
  public isAxiosError = true;
  public status?: number;
  public cause?: unknown;

  constructor(
    message: string,
    config: AxiosRequestConfig,
    code?: string,
    request?: any,
    response?: AxiosResponse
  ) {
    super(message);
    this.name = 'AxiosError';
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
    this.name = 'AxiosHttpError';
  }
}

export class AxiosAbortError extends BaseAxiosError {
  constructor(
    message: string,
    config: AxiosRequestConfig,
    request?: any
  ) {
    super(message, config, AXIOS_ERROR_CODES.ERR_CANCELED, request);
    // axios exposes cancellations as CanceledError
    this.name = 'CanceledError';
  }
}

export class AxiosNetworkError extends BaseAxiosError {
  constructor(
    message: string,
    config: AxiosRequestConfig,
    request?: any
  ) {
    super(message, config, AXIOS_ERROR_CODES.ERR_NETWORK, request);
    this.name = 'AxiosNetworkError';
  }
}

export class AxiosTimeoutError extends BaseAxiosError {
  constructor(
    message: string,
    config: AxiosRequestConfig,
    request?: any
  ) {
    super(message, config, AXIOS_ERROR_CODES.ECONNABORTED, request);
    this.name = 'AxiosTimeoutError';
  }
}

export class AxiosRateLimitError extends BaseAxiosError {
  constructor(
    message: string,
    config: AxiosRequestConfig,
    request?: any,
    response?: AxiosResponse
  ) {
    super(message, config, 'RATE_LIMIT', request, response);
    this.name = 'AxiosRateLimitError';
  }
}

export class AxiosCircuitBreakerError extends BaseAxiosError {
  constructor(
    message: string,
    config: AxiosRequestConfig,
    request?: any
  ) {
    super(message, config, 'CIRCUIT_BREAKER', request);
    this.name = 'AxiosCircuitBreakerError';
  }
}

export class AxiosValidationError extends BaseAxiosError {
  constructor(
    message: string,
    config: AxiosRequestConfig,
    request?: any
  ) {
    super(message, config, 'VALIDATION_ERROR', request);
    this.name = 'AxiosValidationError';
  }
}

export class AxiosConfigurationError extends BaseAxiosError {
  constructor(
    message: string,
    config: AxiosRequestConfig
  ) {
    super(message, config, 'CONFIGURATION_ERROR');
    this.name = 'AxiosConfigurationError';
  }
}

function withCause<T extends BaseAxiosError>(error: T, cause: unknown): T {
  if (cause !== undefined) error.cause = cause;
  return error;
}

export class AxiosErrorFactory {
  static createHttpError(
    message: string,
    config: AxiosRequestConfig,
    code: string,
    request?: any,
    response?: AxiosResponse,
    cause?: unknown
  ): AxiosHttpError {
    return withCause(new AxiosHttpError(message, config, code, request, response), cause);
  }

  static createAbortError(
    message: string,
    config: AxiosRequestConfig,
    request?: any,
    cause?: unknown
  ): AxiosAbortError {
    return withCause(new AxiosAbortError(message, config, request), cause);
  }

  static createNetworkError(
    message: string,
    config: AxiosRequestConfig,
    request?: any,
    cause?: unknown
  ): AxiosNetworkError {
    return withCause(new AxiosNetworkError(message, config, request), cause);
  }

  static createTimeoutError(
    message: string,
    config: AxiosRequestConfig,
    request?: any,
    cause?: unknown
  ): AxiosTimeoutError {
    return withCause(new AxiosTimeoutError(message, config, request), cause);
  }

  static createRateLimitError(
    message: string,
    config: AxiosRequestConfig,
    request?: any,
    response?: AxiosResponse
  ): AxiosRateLimitError {
    return new AxiosRateLimitError(message, config, request, response);
  }

  static createCircuitBreakerError(
    message: string,
    config: AxiosRequestConfig,
    request?: any
  ): AxiosCircuitBreakerError {
    return new AxiosCircuitBreakerError(message, config, request);
  }

  static createValidationError(
    message: string,
    config: AxiosRequestConfig,
    request?: any
  ): AxiosValidationError {
    return new AxiosValidationError(message, config, request);
  }

  static createConfigurationError(
    message: string,
    config: AxiosRequestConfig
  ): AxiosConfigurationError {
    return new AxiosConfigurationError(message, config);
  }
}